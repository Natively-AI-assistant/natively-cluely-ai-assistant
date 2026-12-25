// ElevenLabs between "connected" and "session started" (2026-12-25).
//
// ElevenLabs takes audio only after its message "session_started". The class
// called itself connected as soon as the socket was open, so the next audio
// chunk, 20 ms later, opened a second connection. The first one's
// "session_started" then handed the waiting audio to the second, which was not
// open yet and put it back into the same list, without end: the main process
// stood still for good, with the whole app, whenever somebody was talking and
// that message took longer than a chunk.
//
// The class also wrote the first ten server messages into the log, with what
// was said in them. People send that log to support.
//
// The compiled class against a local server that stands in for ElevenLabs. The
// scenario that never came back runs in a thread of its own, so an old build
// fails instead of hanging the suite.
//
// Platform: shared code, no platform branch; one run covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/ElevenLabsSessionStart2026_12_25.test.mjs
import './_noNetwork.mjs';   // nothing here leaves the computer
import { test, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Everything for ElevenLabs goes to the server of this test, anything else nowhere. */
let port = workerData?.port;
https.request = (opts, ...rest) => {
    if (!/elevenlabs\.io$/.test(opts?.host ?? opts?.hostname ?? '')) throw new Error('this test has no network');
    return http.request({ ...opts, host: '127.0.0.1', hostname: '127.0.0.1', port, protocol: 'http:', agent: undefined, lookup: undefined, createConnection: () => net.connect(port, '127.0.0.1') }, ...rest);
};
const { ElevenLabsStreamingSTT } = require(path.join(repoRoot, 'dist-electron/electron/audio/ElevenLabsStreamingSTT.js'));
const realSetTimeout = setTimeout;   // the tests step the class's own timers
const io = (ms = 12) => new Promise((r) => realSetTimeout(r, ms));
async function until(done, ms = 2_000) { for (let i = 0; i < ms / 5 && !done(); i++) await io(5); }
const CHUNK = Buffer.alloc(640, 1);   // 20 ms

if (!isMainThread) {
    console.log = console.warn = console.error = () => {};
    const stt = new ElevenLabsStreamingSTT('k');
    stt.on('error', () => {});
    stt.setSampleRate(16_000);
    stt.start();
    for (let t = 0; t < 1_000; t += 20) { stt.write(CHUNK); await io(20); }   // somebody talks from the first moment on
    await io(100);
    parentPort.postMessage('came back');
} else {
    const { WebSocketServer } = require(require.resolve('ws', { paths: [repoRoot] }));
    let server, sessions, onSession, stt, events, printed, distance = 0;
    /** The other tests run the class in this thread: not when it would never give it back. */
    let standsStill = false;
    const case_ = (name, run) => test(name, async (t) => { if (standsStill) t.skip('it would stand still here too'); else await run(); });
    const kept = {};
    before(async () => {
        for (const k of ['log', 'warn', 'error']) { kept[k] = console[k]; console[k] = (...a) => printed.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }
        server = http.createServer();
        const wss = new WebSocketServer({ noServer: true });
        server.on('upgrade', (req, socket, head) => realSetTimeout(() => wss.handleUpgrade(req, socket, head, (ws) => {
            const s = { ws, heard: 0, says: (m) => ws.send(JSON.stringify(m)), start: () => s.says({ message_type: 'session_started', config: {} }) };
            ws.on('message', (raw) => { s.heard += Buffer.from(JSON.parse(raw).audio_base_64, 'base64').length / 32; });   // ms of 16 kHz
            ws.on('error', () => {});
            sessions.push(s);
            onSession?.(s);
        }), distance));
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        port = server.address().port;
    });
    after(async () => { Object.assign(console, kept); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
    beforeEach(() => { sessions = []; onSession = null; printed = []; events = []; });
    afterEach(async () => { stt?.stop(); stt = null; for (const s of sessions) s.ws.terminate(); await io(); mock.timers.reset(); });

    async function begin() {
        mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
        stt = new ElevenLabsStreamingSTT('k');
        stt.on('connected', (about) => events.push(['connected', about?.reopen]));
        stt.on('error', (e) => events.push(['error', e.message]));
        stt.on('transcript', (l) => events.push([l.isFinal ? 'final' : 'live', l.text]));
        stt.setSampleRate(16_000);
        stt.start();
        await opened(1);
    }
    /** Connection number `n` is open, and the class knows. */
    async function opened(n) { await until(() => sessions.length >= n && stt.ws?.readyState === 1); await io(); }
    async function started() { sessions.at(-1).start(); await until(() => stt.isSessionReady); await io(); }
    const talk = (ms) => { for (let t = 0; t < ms; t += 20) stt.write(CHUNK); };

    test('talk between "connected" and "session started": one connection, every word heard, and the app goes on', async () => {
        distance = 150;                       // ms to the server, and the next connection takes as long
        onSession = (s) => realSetTimeout(s.start, 100);
        const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { port } });
        const answer = await Promise.race([
            new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); }),
            io(6_000).then(() => 'stood still'),
        ]);
        await worker.terminate();
        distance = 0;
        standsStill = answer !== 'came back';
        assert.equal(answer, 'came back');
        assert.equal(sessions.length, 1);
        assert.equal(sessions[0].heard, 1_000);
    });

    case_('a session that never starts is given up after 10 s; the next one gets the audio', async () => {
        await begin();
        talk(4_000);
        mock.timers.tick(9_990);
        await io();
        assert.equal(sessions.length, 1);
        mock.timers.tick(20);                 // given up
        await until(() => !stt.ws);
        mock.timers.tick(1_000);              // the wait before the next attempt
        await opened(2);
        await started();
        assert.equal(sessions.length, 2);
        assert.equal(sessions[1].heard, 4_000);
        mock.timers.tick(60_000);
        await io();
        assert.equal(sessions.length, 2, 'a session that did start is left alone');
        assert.deepEqual(events, [['connected', 'closed']]);
    });

    case_('sessions that never start are tried less and less often', async () => {
        await begin();
        const at = [];
        for (let t = 0; t < 150_000; t += 1_000) {
            const n = sessions.length;
            mock.timers.tick(1_000);
            await io(4);
            if (!stt.ws || stt.ws.readyState !== 1) await io(6);
            if (sessions.length > n) at.push(t);
        }
        const waits = at.slice(1).map((t, i) => (t - at[i]) / 1_000);
        assert.ok(waits.length >= 3 && waits.every((w, i) => i === 0 || w > waits[i - 1]) && waits.at(-1) >= 25, `${waits.join(', ')} s apart`);
    });

    case_('a socket that is saying goodbye is not replaced twice, and what is said meanwhile comes with the next one', async () => {
        await begin();
        await started();
        mock.timers.tick(6_000);
        const tcp = sessions[0].ws._socket;
        tcp.pause();                          // it does not read our answer yet, so the socket stays half closed
        tcp.write(Buffer.from([0x88, 0x02, 0x03, 0xe8]));   // close, 1000
        await until(() => stt.ws?.readyState === 2);
        talk(500);
        await io();
        assert.equal(sessions.length, 1);
        tcp.resume();
        await until(() => !stt.ws);
        talk(500);
        mock.timers.tick(1_000);
        await opened(2);
        await started();
        assert.deepEqual([sessions.length, sessions[1].heard], [2, 1_000]);
    });

    case_('what an old socket still says after stop() and start() is not taken for the new one', async () => {
        await begin();
        const old = stt.ws;
        const handlers = Object.fromEntries(['open', 'message', 'close', 'error'].map((e) => [e, old.listeners(e)[0]]));
        stt.stop();
        stt.start();
        const current = stt.ws;
        handlers.open();
        handlers.message(Buffer.from('{"message_type":"session_started"}'));
        handlers.error(new Error('late'));
        handlers.close(1006, Buffer.from(''));
        talk(1_000);
        assert.deepEqual([stt.ws === current, events], [true, []]);
        await opened(2);
        await started();
        mock.timers.tick(5_000);
        await io();
        assert.deepEqual([sessions.length, sessions[0].heard, sessions[1].heard], [2, 0, 1_000]);
    });

    case_('nothing that was said is written into the log', async () => {
        await begin();
        await started();
        sessions[0].says({ message_type: 'partial_transcript', text: 'my current salary is ninety' });
        sessions[0].says({ message_type: 'committed_transcript', text: 'my current salary is ninety thousand' });
        await until(() => events.length >= 3);
        assert.deepEqual(events.slice(1), [['live', 'my current salary is ninety'], ['final', 'my current salary is ninety thousand']]);
        assert.deepEqual(printed.filter((l) => /salary|ninety/.test(l)), []);
        assert.equal(printed.filter((l) => /Message \d: \w+, \d+ characters/.test(l)).length, 3, 'what kind of message came still is');
    });
}
