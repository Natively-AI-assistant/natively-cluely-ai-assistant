// The connection to the Natively server stays open between two questions.
//
// Node's fetch closes it after 4 idle seconds, the server after 60. Nearly
// every question paid for a new one first: 286 ms to the first byte instead of
// 97 ms. The dangers of keeping it are tested here as well: another network,
// sleep, a connection that is closed at the very moment of the request, one
// that says nothing any more, and a proxy.
import { test, describe, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keepApiConnection, plainPoolClass, currentAddresses, KEEP_MS } from '../keptApiConnection.ts';
import { wrapFetchForApiFailures } from '../apiFailureHook.ts';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let seen = []; // every request as [connection number, path, body]
let connections = 0;
let answer = (_n, _req, res) => res.end('ok');
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => { seen.push([req.socket.number, req.url, body]); answer(req.socket.number, req, res); });
});
server.keepAliveTimeout = 0; // never closes an idle connection by itself
server.on('connection', (socket) => { connections += 1; socket.number = connections; socket.on('error', () => {}); });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const API = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { seen = []; answer = (_n, _req, res) => res.end('ok'); });

/** A computer whose clock and network can be changed, with the app's own failure hook on top. */
function computer() {
  const state = { skipped: 0, network: 'home', failures: [] };
  const fetchNow = wrapFetchForApiFailures(
    keepApiConnection(globalThis.fetch, { apiOrigin: API, now: () => Date.now() + state.skipped, addresses: () => state.network }),
    { apiOrigin: API, onFailure: (_reason, text) => state.failures.push(text), describe: (e) => String(e.cause?.code ?? e.message) },
  );
  const ask = async (question, path = '/v1/chat', init = {}) => {
    const said = await (await fetchNow(`${API}${path}`, { method: 'POST', body: question, ...init })).text();
    await sleep(20); // the library frees a connection a moment after the answer
    return said;
  };
  return { state, ask, fetch: fetchNow };
}
const usedConnections = () => seen.map(([n]) => n);

describe('a question some seconds after the last one', () => {
  test('uses the connection that is already open; other requests stay as they were', async () => {
    const { ask } = computer();
    await ask('one'); await ask('plans', '/v1/plans');
    await sleep(5_200); // longer than the 4 seconds fetch keeps a connection
    await ask('two'); await ask('search', '/v1/embed'); await ask('plans', '/v1/plans');
    const [one, plans, two, embed, plansAgain] = usedConnections();
    assert.equal(two, one, 'the second question did not pay for a new connection');
    assert.equal(embed, one, 'nor did the search in the documents');
    assert.notEqual(plansAgain, plans, 'a request nobody waits for is not kept');
    assert.notEqual(plans, one);
  });

  test('the system looks after the open connection every 10 seconds, and it is closed before the server does it', async () => {
    const calls = [];
    const original = net.Socket.prototype.setKeepAlive;
    net.Socket.prototype.setKeepAlive = function (...args) { calls.push(args); return original.apply(this, args); };
    try { await computer().ask('one'); } finally { net.Socket.prototype.setKeepAlive = original; }
    assert.deepEqual(calls.filter(([on]) => on), [[true, 10_000]]);
    assert.ok(KEEP_MS < 60_000);
  });
});

describe('a connection that may be dead is not used', () => {
  test('after the network changed', async () => {
    const { ask, state } = computer();
    await ask('at home'); state.network = 'phone hotspot'; await ask('on the way'); await ask('still on the way');
    const [home, way, still] = usedConnections();
    assert.notEqual(way, home); assert.equal(still, way);
  });

  test('after sleep', async () => {
    const { ask, state } = computer();
    await ask('before'); state.skipped = 10 * 60_000; await ask('after');
    assert.notEqual(usedConnections()[1], usedConnections()[0]);
  });

  test('after one that gave no answer for seconds', async () => {
    const { ask, state } = computer();
    answer = (_n, _req, res) => setTimeout(() => res.end('ok'), 30);
    await Promise.all([ask('a'), ask('b')]); // two open connections
    const open = new Set(usedConnections()); assert.equal(open.size, 2);
    answer = () => {};
    const stop = new AbortController(); const silent = ask('c', '/v1/chat', { signal: stop.signal });
    await sleep(30); state.skipped = 2_000; stop.abort(new Error('connect timeout'));
    await assert.rejects(silent, /connect timeout/);
    answer = (_n, _req, res) => res.end('ok');
    await ask('d');
    assert.ok(open.has(usedConnections()[2])); assert.ok(!open.has(usedConnections()[3]), 'the other old connection is not trusted either');
    assert.deepEqual(state.failures, []);
  });
});

describe('a connection that turns out to be closed at the moment of the request', () => {
  for (const [how, cut] of [['closed', (socket) => socket.destroy()], ['reset', (socket) => socket.resetAndDestroy()]]) {
    test(`${how}: the request is sent once more on a new one, and nothing is reported`, async () => {
      const { ask, state } = computer();
      await ask('one');
      const first = usedConnections()[0];
      answer = (n, req, res) => (n === first ? cut(req.socket) : res.end('answered'));
      assert.equal(await ask('two'), 'answered');
      assert.deepEqual(seen.map(([, , body]) => body), ['one', 'two', 'two']);
      assert.deepEqual(state.failures, []);
    });
  }

  test('a new connection that is cut fails as it always did: one request, reported', async () => {
    const { ask, state } = computer();
    answer = (_n, req) => req.socket.destroy();
    await assert.rejects(ask('one'), TypeError);
    assert.equal(seen.length, 1); assert.equal(state.failures.length, 1);
  });

  test('when the new one is cut as well, the failure comes out, after two requests', async () => {
    const { ask, state } = computer();
    await ask('one');
    answer = (_n, req) => req.socket.destroy();
    await assert.rejects(ask('two'), TypeError);
    assert.equal(seen.length, 3); assert.equal(state.failures.length, 1);
  });

  // The server may be answering it already: sent again it would be answered, and charged, twice.
  test('a connection that drops while the server is answering: the question is not sent again', async () => {
    const { ask, state } = computer();
    await ask('one');
    answer = (_n, req) => { state.skipped += 1_200; req.socket.destroy(); };
    await assert.rejects(ask('two'), TypeError);
    assert.deepEqual(seen.map(([, , body]) => body), ['one', 'two']);
    assert.equal(state.failures.length, 1);
  });

  // After a stopped answer, after "Connection: close" and beside another question there is no open connection to use:
  // the question goes out on a new one, and a new one was not closed before.
  for (const [how, before] of [
    ['after an answer that was stopped', async ({ fetch }) => {
      const stop = new AbortController();
      answer = (_n, _req, res) => { res.write('first '); };
      const running = await fetch(`${API}/v1/chat`, { method: 'POST', body: 'long', signal: stop.signal });
      const reader = running.body.getReader(); await reader.read(); stop.abort(); await reader.read().catch(() => {}); await sleep(50);
    }],
    ['after the server closed the connection behind an answer', async ({ ask }) => {
      answer = (_n, _req, res) => { res.setHeader('connection', 'close'); res.end('ok'); };
      await ask('last on this one'); await sleep(50);
    }],
    ['beside another question', async ({ ask }) => {
      answer = (_n, _req, res) => setTimeout(() => res.end('ok'), 400);
      void ask('takes long').catch(() => {}); await sleep(50);
    }],
  ]) {
    test(`${how}: a question the server took on a new connection is not sent again`, async () => {
      const pc = computer();
      await pc.ask('one');
      await before(pc);
      answer = (_n, req) => setTimeout(() => req.socket.destroy(), 150);
      await assert.rejects(pc.ask('two'), TypeError);
      await sleep(300);
      assert.equal(seen.filter(([, , body]) => body === 'two').length, 1);
      assert.equal(pc.state.failures.length, 1);
    });
  }

  test('a question that was cancelled is not sent again, and the next one still finds an open connection', async () => {
    const { ask } = computer();
    answer = (_n, _req, res) => setTimeout(() => res.end('ok'), 30);
    await Promise.all([ask('a'), ask('b')]);
    const open = new Set(usedConnections());
    const stop = new AbortController(); const cancelled = ask('c', '/v1/chat', { signal: stop.signal });
    await sleep(10); stop.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    await ask('d');
    assert.equal(seen.length, 4); assert.ok(open.has(usedConnections()[3]));
  });
});

test('an answer that is still being written goes on when the network changes under it', async () => {
  const { fetch, ask, state } = computer();
  answer = (_n, req, res) => { if (seen.length > 1) return res.end('ok'); res.write('first '); setTimeout(() => res.end('second'), 120); };
  const running = await fetch(`${API}/v1/chat`, { method: 'POST', body: 'long' });
  state.network = 'office'; await ask('next');
  assert.equal(await running.text(), 'first second');
});

test('a question that starts while another one lets go of the connections is sent on a new one', async () => {
  let open; const gate = new Promise((resolve) => { open = resolve; });
  let network = 'home'; let held = 0;
  const f = keepApiConnection(async (...args) => { if (args[1].body === 'held') { held += 1; if (held === 1) await gate; } return fetch(...args); }, { apiOrigin: API, addresses: () => network });
  const waiting = f(`${API}/v1/chat`, { method: 'POST', body: 'held' });
  network = 'office'; await (await f(`${API}/v1/chat`, { method: 'POST', body: 'other' })).text(); await sleep(20);
  open();
  assert.equal(await (await waiting).text(), 'ok');
  assert.equal(held, 2); assert.deepEqual(seen.map(([, , body]) => body), ['other', 'held'], 'the server got it once');
});

test('only text requests to our own server are touched', async () => {
  const got = [];
  const f = keepApiConnection(async (...args) => { got.push(args); return new Response('ok'); }, { apiOrigin: API });
  const init = { method: 'POST', body: 'x' };
  for (const args of [['https://example.com/v1/chat', init], [`${API}/v1/chat/other`, init], [`${API}/v1/trial/start`, init], [`${API}/v1/chat`], ['not an address', init],
    [new Request(`${API}/v1/chat`, init)], [`${API}/v1/chat`, { method: 'POST', body: new Uint8Array(3) }]]) {
    await f(...args);
    assert.ok(got.at(-1)[0] === args[0] && got.at(-1)[1] === args[1], String(args[0]?.url ?? args[0]));
  }
  await f(`${API}/v1/chat`, init);
  assert.ok(got.at(-1)[1].dispatcher); assert.equal(init.dispatcher, undefined, 'the caller\'s own object is left alone');
});

test('a proxy set in the environment stays in charge', async () => {
  assert.equal(plainPoolClass()?.name, 'Agent');
  const asked = [];
  const proxy = http.createServer((req, res) => { asked.push(req.url); res.end('through the proxy'); });
  proxy.on('connect', (req, socket) => { asked.push(req.url); socket.end('HTTP/1.1 502 no\r\n\r\n'); });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${proxy.address().port}`;
  const code = `import(${JSON.stringify(new URL('../keptApiConnection.ts', import.meta.url).href)}).then(async ({ keepApiConnection, plainPoolClass }) => {
    const f = keepApiConnection(globalThis.fetch, { apiOrigin: 'http://api.example.invalid' });
    const said = await f('http://api.example.invalid/v1/chat', { method: 'POST', body: 'x' }).then((r) => r.status, (e) => e.cause?.code ?? e.message);
    console.log(JSON.stringify([plainPoolClass() === null, said]));
  });`;
  const env = { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: address, http_proxy: address, NO_PROXY: '', no_proxy: '' };
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env, cwd: fileURLToPath(new URL('.', import.meta.url)) });
  let out = ''; child.stdout.on('data', (d) => { out += d; });
  await new Promise((resolve) => child.on('close', resolve));
  proxy.closeAllConnections(); proxy.close();
  assert.equal(JSON.parse(out.trim().split('\n').at(-1))[0], true);
  assert.equal(asked.length, 1, 'the request went to the proxy');
  assert.match(asked[0], /api\.example\.invalid/);
});

test('the addresses: every one the server can be reached from, on macOS and on Windows', () => {
  const at = (address, internal = false) => ({ address, internal });
  const mac = { lo0: [at('127.0.0.1', true)], en0: [at('fe80::1c2:3ff:fe4d:5e6f'), at('192.168.1.23')], awdl0: [at('fe80::aa')], utun3: [at('fe80::bb')] };
  assert.equal(currentAddresses(mac), '192.168.1.23');
  assert.equal(currentAddresses({ ...mac, awdl0: undefined, utun4: [at('fe80::cc')] }), currentAddresses(mac), 'what macOS adds and removes by itself');
  assert.notEqual(currentAddresses({ ...mac, utun5: [at('10.8.0.2')] }), currentAddresses(mac), 'a VPN');
  const windows = { 'Wi-Fi': [at('FE80::9'), at('10.0.0.5')], 'Loopback Pseudo-Interface 1': [at('::1', true)] };
  assert.equal(currentAddresses(windows), '10.0.0.5');
  assert.notEqual(currentAddresses({ ...windows, 'Wi-Fi': [at('172.20.10.4')] }), currentAddresses(windows), 'a phone hotspot');
  assert.ok(!currentAddresses().split(' ').includes('127.0.0.1'));
});
