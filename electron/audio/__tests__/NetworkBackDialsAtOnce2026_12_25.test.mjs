// Speech providers dial at once when the network is back (2026-12-25).
//
// After a lost connection every provider waits longer and longer between two
// tries, up to 30 s, and a try made while packets vanish hangs for 10 to 15 s.
// So live text came back up to 18 s after the network had (756 simulated
// outages: 4.6 s on average without a network, now 1.0 s), and after three
// minutes Deepgram, Soniox, ElevenLabs and NVIDIA gave up, until somebody had
// talked long enough for the meeting's watchdog to start them again. Google's
// library waits by itself, up to two minutes: 45 s without a network kept the
// live text away for 21 s more.
//
// While a provider wants a connection and has none, it now knocks at the
// server's door every two seconds (serverDoor.ts) and dials as soon as a knock
// is answered after one that was not. A server that is there and refuses is
// still tried less and less often.
//
// The compiled classes, their timers stepped, on a pretended network.
//
// Platform: shared code, no platform branch; one run covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/NetworkBackDialsAtOnce2026_12_25.test.mjs
import { outside } from './_noNetwork.mjs';
import { test, describe, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const compiled = (name) => require(path.join(repoRoot, 'dist-electron/electron/audio', `${name}.js`));

/** 'away': a dial fails at once. 'silent': it is never answered. 'refuses': the server ends it. 'up': it opens. */
let network = 'up';
let dials = [], port = 0;
const dialled = () => dials.push(Date.now());
function set(state) { network = state; outside.answers = { away: false, silent: 'never', refuses: true, up: true }[state]; }

/** What `ws` holds while it dials. */
class Request extends EventEmitter {
    constructor(error) { super(); if (error) process.nextTick(() => { if (!this.aborted) this.emit('error', error); }); }
    end() {} abort() { this.aborted = true; } destroy() { this.aborted = true; } setHeader() {}
}
const unreachable = () => Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH', syscall: 'connect' });
const reset = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', syscall: 'read' });
https.request = (opts) => {
    dialled();
    if (network === 'silent') return new Request();
    if (network !== 'up') return new Request(network === 'away' ? unreachable() : reset());
    return http.request({ ...opts, host: '127.0.0.1', hostname: '127.0.0.1', port, protocol: 'http:', agent: undefined, lookup: undefined, createConnection: () => net.connect(port, '127.0.0.1') });
};
/** Deepgram's SDK takes the built-in WebSocket, which never says why it failed. */
globalThis.WebSocket = class {
    readyState = 0;
    constructor() {
        dialled();
        if (network === 'up') process.nextTick(() => { this.readyState = 1; this.onopen?.({}); });
        else if (network !== 'silent') process.nextTick(() => { this.readyState = 3; this.onerror?.({ type: 'error' }); this.onclose?.({ code: 1006, reason: '' }); });
    }
    send() {}
    close() { this.readyState = 3; }
};
/** NVIDIA's gRPC call. */
function call() {
    dialled();
    const stream = Object.assign(new EventEmitter(), { write: () => true, end() {}, cancel() {} });
    if (network === 'away' || network === 'refuses') process.nextTick(() => stream.emit('error', Object.assign(new Error('14 UNAVAILABLE'), { code: 14 })));
    return stream;
}

const PROVIDERS = {
    Deepgram: () => new (compiled('DeepgramStreamingSTT').DeepgramStreamingSTT)('k'),
    Soniox: () => new (compiled('SonioxStreamingSTT').SonioxStreamingSTT)('k'),
    ElevenLabs: () => new (compiled('ElevenLabsStreamingSTT').ElevenLabsStreamingSTT)('k'),
    Qwen: () => new (compiled('QwenRealtimeSTT').QwenRealtimeSTT)('k'),
    OpenAI: () => new (compiled('OpenAIStreamingSTT').OpenAIStreamingSTT)('k'),
    Natively: () => new (compiled('NativelyProSTT').NativelyProSTT)('natively_sk_x', 'system', { flags: { isRelayEnabled: () => false, getForceRegion: () => null, isRailwayFallbackEnabled: () => true, getMaxSampleRate: () => 48000, getMaxChannels: () => 1, getAllowDualStream: () => true }, telemetry: { event() {} } }),
    NVIDIA: () => new (compiled('NvidiaNimStreamingSTT').NvidiaNimStreamingSTT)('k', undefined, call),
};

let server, stt, errors;
const kept = {};
const turn = () => new Promise((r) => setImmediate(r));
async function pass(ms) { for (let t = 0; t < ms; t += 100) { mock.timers.tick(100); await turn(); await turn(); } }
/** Seconds from now until the next dial. */
async function nextDial(limitS) {
    const n = dials.length, from = Date.now();
    while (dials.length === n && Date.now() - from < limitS * 1000) await pass(100);
    return dials.length > n ? (dials[n] - from) / 1000 : Infinity;
}
before(async () => {
    for (const k of ['log', 'warn', 'error']) { kept[k] = console[k]; console[k] = () => {}; }
    const { WebSocketServer } = require(require.resolve('ws', { paths: [repoRoot] }));
    server = http.createServer();
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws) => ws.on('error', () => {}));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
after(async () => { Object.assign(console, kept); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 }); dials = []; errors = []; outside.tried = []; });
afterEach(async () => { stt?.stop(); stt = null; await turn(); mock.timers.reset(); });
async function begin(name, state) {
    set(state);
    stt = PROVIDERS[name]();
    stt.on('error', (e) => errors.push(e));
    stt.setSampleRate(16_000);
    stt.start();
    await turn();
}

for (const name of Object.keys(PROVIDERS)) describe(name, () => {
    test('no network for 45 s: the next dial comes within two seconds of its return', async () => {
        await begin(name, 'away');
        await pass(45_000);
        if (name !== 'OpenAI') assert.ok(dials.length <= 8, `still tried less and less often: ${dials.length} dials`);   // OpenAI: every two seconds, by its own rule
        set('up');
        const wait = await nextDial(40);
        assert.ok(wait <= 2.3, `dialled after ${wait} s`);
    });

    test('ten minutes without a network are no reason to give up', async () => {
        await begin(name, 'away');
        await pass(600_000);
        assert.ok(!errors.some((e) => e.terminal), 'nothing says it has stopped for good');
        set('up');
        const wait = await nextDial(40);
        assert.ok(wait <= 2.3, `dialled after ${wait} s`);
    });

    test('a dial made while packets vanish is not waited for once the network is back', async () => {
        await begin(name, 'silent');
        await pass(5_000);
        assert.equal(dials.length, 1);
        set('up');
        const wait = await nextDial(40);
        // NVIDIA's call holds the audio written into it and goes on by itself when its connection comes.
        if (name === 'NVIDIA') assert.equal(wait, Infinity);
        else assert.ok(wait <= 4.3, `dialled after ${wait} s`);
    });

    test('a server that is there and refuses is tried less and less often, as before', async () => {
        await begin(name, 'refuses');
        await pass(60_000);
        const waits = dials.slice(1).map((t, i) => t - dials[i]);
        assert.ok(dials.length <= ({ OpenAI: 12, Qwen: 9 }[name] ?? 8), `${dials.length} dials: ${waits}`);
        assert.ok(outside.tried.length <= dials.length, 'at most one knock per dial');
    });

    test('while a connection stands nothing knocks, and after stop() nothing dials or knocks', async () => {
        await begin(name, 'up');
        for (let i = 0; i < 200 && name !== 'NVIDIA' && !(stt.isOpen || (stt.ws ?? stt.socket)?.readyState === 1); i++) await turn();
        if (name === 'NVIDIA') stt.stream.emit('data', { results: [] });
        await pass(4_000);
        assert.deepEqual(outside.tried, []);
        stt.stop();
        set('away');
        await begin(name, 'away');
        await pass(5_000);
        stt.stop();
        const [d, k] = [dials.length, outside.tried.length];
        set('up');
        await pass(60_000);
        assert.deepEqual([dials.length, outside.tried.length], [d, k]);
    });
});

describe('the gRPC providers', () => {
    const read = (file) => fs.readFileSync(path.join(repoRoot, 'electron/audio', file), 'utf8');
    test('Google: the library\'s own wait between two connects stays at two seconds', () => {
        assert.match(read('GoogleSTT.ts'), /new speech\.SpeechClient\(\{\s*keyFilename,[\s\S]{0,500}'grpc\.max_reconnect_backoff_ms': 2_000,\s*\}\)/);
        // The option travels: google-gax hands every "grpc." option to the channel.
        assert.match(fs.readFileSync(path.join(repoRoot, 'node_modules/google-gax/build/src/grpc.js'), 'utf8'), /key\.startsWith\('grpc\.'\)/);
    });
    test('NVIDIA: every call has its own connection, and it is closed with the call', () => {
        assert.match(read('rivaProto.ts'), /call\.on\('status', \(\) => client\.close\(\)\);/);
    });
});
