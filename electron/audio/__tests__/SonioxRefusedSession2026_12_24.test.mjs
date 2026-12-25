// Soniox opens the socket first and refuses the session after, with an error frame (429,
// 5xx) and a clean close. The reconnect ladder was reset at 'open', so a server that kept
// refusing was asked again every second for the rest of the meeting, and the class never
// got to its own give-up (2026-12-24). Only a session that worked for a while resets it.
//
// The real class, bundled from source, on a fake socket. It has no platform branch: one
// run is the same code on macOS and Windows.
import './_noNetwork.mjs';   // nothing here leaves the computer
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const FAKE_WS = `
  const { EventEmitter } = require('node:events');
  class WebSocket extends EventEmitter {
    constructor(url) { super(); this.url = url; this.readyState = 0; this.sent = []; this.madeAt = Date.now(); globalThis.__sockets.push(this); }
    send(x) { this.sent.push(x); }
    ping() {}
    close(code) { this.readyState = 2; setTimeout(() => { this.readyState = 3; this.emit('close', code ?? 1005, Buffer.alloc(0)); }, 5); }
  }
  Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  module.exports = WebSocket; module.exports.default = WebSocket; module.exports.WebSocket = WebSocket;`;
const { SonioxStreamingSTT } = await (async () => {
    const out = await build({
        entryPoints: [path.join(ROOT, 'electron/audio/SonioxStreamingSTT.ts')],
        bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', packages: 'external', external: ['../../premium/*'],
        plugins: [{ name: 'fakes', setup(b) {
            b.onResolve({ filter: /^ws$/ }, (a) => ({ path: a.path, namespace: 'fake' }));
            b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: FAKE_WS, loader: 'js' }));
        } }],
    });
    const m = { exports: {} };
    new Function('module', 'exports', 'require', out.outputFiles[0].text)(m, m.exports, createRequire(path.join(ROOT, 'package.json')));
    return m.exports;
})();

const json = (s, message) => s.emit('message', Buffer.from(JSON.stringify(message)));
const opens = (s) => { s.readyState = 1; s.emit('open'); };
const closes = (s, code) => { s.readyState = 3; s.emit('close', code, Buffer.alloc(0)); };
const chunk = (n) => Buffer.alloc(640, n);
const heard = (s) => s.sent.filter(Buffer.isBuffer).map((b) => b[0]);

/** `answer`: what the server does with each new socket, 100 ms after it was made. */
function meeting(t, answer = () => {}) {
    for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {});
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-24T09:00:00Z') });
    const sockets = globalThis.__sockets = [];
    const said = [];
    const errors = [];
    const stt = new SonioxStreamingSTT('k');
    stt.on('transcript', (s) => said.push(`${s.isFinal ? 'final' : 'interim'}: ${s.text}`));
    stt.on('error', (e) => errors.push({ at: Date.now(), message: e.message, terminal: e.terminal === true }));
    const startedAt = Date.now();
    let answered = 0;
    const run = (ms, talking = false) => {
        for (let left = ms; left > 0; left -= 20) {
            if (talking) stt.write(chunk(1));
            t.mock.timers.tick(20);
            while (answered < sockets.length && Date.now() - sockets[answered].madeAt >= 100) answer(sockets[answered], answered++);
        }
    };
    stt.start();
    return { stt, sockets, said, errors, run, since: (at) => at - startedAt };
}

const refuses = (code) => (s) => {
    opens(s);
    json(s, { error_code: code, error_message: 'try again later' });
    closes(s, 1000);
};

for (const code of [429, 503]) {
    test(`a session that is refused each time (${code}) is asked for less and less often, and reported`, (t) => {
        const { sockets, errors, run, since } = meeting(t, refuses(code));
        run(20_000, true);
        assert.deepEqual(sockets.map((s) => Math.round(since(s.madeAt) / 1000)), [0, 1, 3, 7, 15], 'one second, two, four, eight');
        assert.equal(errors.length, 5, 'main hears of each one: at the fifth it takes a stand-in or says "failed"');
        run(10 * 60_000 - 20_000, true);
        assert.ok(sockets.length <= 40, `${sockets.length} connections in ten minutes`);
        assert.ok(errors.some((e) => e.terminal), 'and it says when it gives up');
        assert.ok(sockets.length > 11, 'but tries again while there is audio');
    });
}

test('a refusal that passes: the words said meanwhile and after are heard, once', (t) => {
    let refused = 0;
    const { stt, sockets, said, run } = meeting(t, (s) => (refused++ < 2 ? refuses(503)(s) : opens(s)));
    run(1_200);
    stt.write(chunk(7)); // while it waits for the third try
    run(3_000);
    stt.write(chunk(8));
    assert.equal(sockets.length, 3);
    assert.deepEqual(heard(sockets[2]), [7, 8]);
    json(sockets[2], { tokens: [{ text: 'Back again.', is_final: true }] });
    assert.deepEqual(said, ['final: Back again.']);
});

test('a session that worked and was lost in the middle of a sentence is back after a second', (t) => {
    let first = 0;
    const { stt, sockets, said, run } = meeting(t, (s) => (first++ < 3 ? refuses(503)(s) : opens(s)));
    run(8_000);
    assert.equal(sockets.length, 4, 'open at the fourth try');
    json(sockets[3], { tokens: [{ text: 'and the next', is_final: false }] });
    run(6_000);
    closes(sockets[3], 1006);
    stt.write(chunk(9));
    run(1_200);
    assert.equal(sockets.length, 5, 'one second, not eight: the ladder starts afresh');
    assert.deepEqual(heard(sockets[4]), [9], 'with what was said meanwhile');
    json(sockets[4], { tokens: [{ text: 'and the next one is.', is_final: true }] });
    assert.deepEqual(said, ['interim: and the next', 'final: and the next one is.']);
});

test('a silent call still reconnects with the next words, not on its own', (t) => {
    const { stt, sockets, run } = meeting(t, opens);
    run(21_000);
    json(sockets[0], { error_code: 408, error_message: 'Audio timeout' });
    closes(sockets[0], 1000);
    run(60_000);
    assert.equal(sockets.length, 1);
    stt.write(chunk(5));
    run(200);
    assert.equal(sockets.length, 2);
    assert.deepEqual(heard(sockets[1]), [5]);
});

test('stop() while it waits to reconnect: nothing opens and nothing is said any more', (t) => {
    const { stt, sockets, said, errors, run } = meeting(t, refuses(503));
    run(4_000);
    const [connections, reported] = [sockets.length, errors.length];
    stt.stop();
    stt.write(chunk(1));
    run(120_000);
    assert.equal(sockets.length, connections);
    assert.equal(errors.length, reported);
    assert.deepEqual(said, []);
});
