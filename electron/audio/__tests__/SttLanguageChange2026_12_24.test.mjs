// A language picked during a meeting was ignored by an open session (2026-12-24):
// - Qwen and NVIDIA NIM tell the provider the language once, when the session opens,
//   and kept that session, so the rest of the meeting was heard in the old language.
//   NVIDIA did the same with the sample rate.
// - Natively looked at "the server said connected" instead of "the language is already
//   sent": a change in the round trip between the two was ignored.
// A new session takes over now, and the old one still says what it had heard, but only in
// the meeting it was opened for: after a real stop() that final landed in the next one.
//
// The real classes, bundled from source, on fake sockets: no network, no key, no audio.
// None of them has a platform branch: one run is the same code on macOS and Windows.
import './_noNetwork.mjs';   // nothing here leaves the computer
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const FAKES = {
    ws: `
      const { EventEmitter } = require('node:events');
      class WebSocket extends EventEmitter {
        constructor(url) { super(); this.url = url; this.readyState = 0; this.sent = []; globalThis.__sockets.push(this); }
        send(x) { this.sent.push(x); }
        ping() {}
        close(code) { this.readyState = 2; setTimeout(() => { this.readyState = 3; this.emit('close', code ?? 1005, Buffer.alloc(0)); }, 5); }
        terminate() {
          const connecting = this.readyState === 0; this.readyState = 3;
          setTimeout(() => { if (connecting) this.emit('error', new Error('WebSocket was closed before the connection was established')); this.emit('close', 1006, Buffer.alloc(0)); }, 0);
        }
      }
      Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
      module.exports = WebSocket; module.exports.default = WebSocket; module.exports.WebSocket = WebSocket;`,
    electron: "exports.app = { isPackaged: false, getPath: () => '.', getAppPath: () => '.', getVersion: () => '0', isReady: () => false, on() {} };",
};
const classes = await (async () => {
    const out = await build({
        stdin: { contents: ['NvidiaNimStreamingSTT', 'NativelyProSTT', 'QwenRealtimeSTT'].map((n) => `export { ${n} } from './${n}';`).join('\n'), resolveDir: path.join(ROOT, 'electron/audio'), loader: 'ts' },
        bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', packages: 'external', external: ['../../premium/*'],
        plugins: [{ name: 'fakes', setup(b) {
            b.onResolve({ filter: /^(ws|electron)$/ }, (a) => ({ path: a.path, namespace: 'fake' }));
            b.onLoad({ filter: /.*/, namespace: 'fake' }, (a) => ({ contents: FAKES[a.path], loader: 'js' }));
        } }],
    });
    const m = { exports: {} };
    new Function('module', 'exports', 'require', out.outputFiles[0].text)(m, m.exports, createRequire(path.join(ROOT, 'package.json')));
    return m.exports;
})();

const json = (s, message) => s.emit('message', Buffer.from(JSON.stringify(message)));
const chunk = (n) => Buffer.alloc(640, n); // 20 ms at 16 kHz, told apart by its bytes
const settled = () => Promise.resolve();

/** A provider in a meeting. Everything it says is kept as short text. */
function meeting(t, stt) {
    for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {});
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-24T09:00:00Z') });
    const said = [];
    stt.on('transcript', (s) => said.push(`${s.isFinal ? 'final' : 'interim'}: ${s.text}`));
    stt.on('endpoint', () => said.push('endpoint'));
    stt.on('error', (e) => said.push(`error: ${e.message}`));
    stt.on('connected', (c) => said.push(`connected${c?.reopen ? ` (${c.reopen})` : ''}`));
    return { stt, said, wait: (ms) => { for (let left = ms; left > 0; left -= 50) t.mock.timers.tick(Math.min(50, left)); } };
}

// ── Qwen ─────────────────────────────────────────────────────────────────────

describe('Qwen', () => {
    const events = (s) => s.sent.map((x) => JSON.parse(x));
    const heard = (s) => events(s).filter((e) => e.type === 'input_audio_buffer.append').map((e) => Buffer.from(e.audio, 'base64')[0]);
    const language = (s) => events(s).find((e) => e.type === 'session.update')?.session.input_audio_transcription?.language;
    const opens = (s) => { s.readyState = 1; s.emit('open'); json(s, { type: 'session.created' }); };
    const ready = (s) => { opens(s); json(s, { type: 'session.updated' }); };
    const text = (s, words) => json(s, { type: 'conversation.item.input_audio_transcription.text', text: words });
    const final = (s, words) => json(s, { type: 'conversation.item.input_audio_transcription.completed', transcript: words });
    const start = (t, key = 'english-us') => {
        globalThis.__sockets = [];
        const stt = new classes.QwenRealtimeSTT('k');
        stt.setRecognitionLanguage(key);
        const m = meeting(t, stt);
        stt.start();
        return { ...m, sockets: globalThis.__sockets };
    };

    test('a new language opens a new session; no audio is lost and the old one still says its last words', (t) => {
        const { stt, said, sockets, wait } = start(t);
        ready(sockets[0]);
        stt.write(chunk(1));
        text(sockets[0], 'and the next');
        stt.setRecognitionLanguage('french');
        assert.equal(sockets.length, 2);
        stt.write(chunk(2));
        assert.equal(events(sockets[0]).at(-1).type, 'session.finish', 'ended the way that keeps its last final');

        // What the old one still says: its final, not an interim or a turn end over the new one's words.
        text(sockets[0], 'and the next one is');
        json(sockets[0], { type: 'input_audio_buffer.speech_stopped' });
        final(sockets[0], 'And the next one is.');
        json(sockets[0], { type: 'session.finished' });
        wait(100);

        ready(sockets[1]);
        assert.equal(language(sockets[1]), 'fr');
        stt.write(chunk(3));
        assert.deepEqual([heard(sockets[0]), heard(sockets[1])], [[1], [2, 3]], 'every chunk once');
        final(sockets[1], 'Bonjour.');
        wait(5_000);
        assert.deepEqual(said, ['connected', 'interim: and the next', 'final: And the next one is.', 'connected (planned)', 'final: Bonjour.']);
        assert.equal(sockets.length, 2);
    });

    test('before the settings went out they carry the new language; the same language changes nothing', (t) => {
        const { stt, sockets } = start(t);
        stt.setRecognitionLanguage('german');
        ready(sockets[0]);
        assert.equal(language(sockets[0]), 'de');
        stt.setRecognitionLanguage('german');
        stt.setRecognitionLanguage('auto');
        stt.setRecognitionLanguage('greek'); // not one Qwen knows: auto as well
        assert.equal(sockets.length, 2, 'one new session, for auto');
        ready(sockets[1]);
        assert.equal(language(sockets[1]), undefined);
    });

    test('a connection lost in the middle of a sentence: the words said until the next one is open are kept', (t) => {
        const { stt, said, sockets, wait } = start(t);
        ready(sockets[0]);
        stt.write(chunk(1));
        sockets[0].readyState = 3;
        sockets[0].emit('close', 1006, Buffer.alloc(0));
        for (let n = 2; n < 152; n++) { stt.write(chunk(n)); wait(20); } // 3 s: one second of waiting, two of connecting
        assert.equal(sockets.length, 2);
        ready(sockets[1]);
        assert.deepEqual(heard(sockets[1]), Array.from({ length: 150 }, (_, i) => i + 2));
        assert.deepEqual(said, ['connected', 'connected (closed)']);
    });

    test('stop() while reconnecting: nothing opens and nothing is said any more', async (t) => {
        const { stt, said, sockets, wait } = start(t);
        ready(sockets[0]);
        stt.setRecognitionLanguage('french');
        stt.stop();
        await settled();
        final(sockets[0], 'Too late.');
        wait(40_000);
        assert.equal(sockets.length, 2);
        assert.equal(sockets[1].readyState, 3, 'the half-open one is closed');
        assert.deepEqual(said, ['connected']);
    });

    test('the last final after stop(): kept when main reconnects the channel, not said in the next meeting', async (t) => {
        const { stt, said, sockets } = start(t);
        ready(sockets[0]);
        stt.stop();
        stt.start(); // main's reconnect: in one go
        await settled();
        final(sockets[0], 'Same meeting.');
        ready(sockets[1]);
        stt.stop();
        await settled();
        stt.start(); // the next meeting
        final(sockets[1], 'Last meeting.');
        assert.deepEqual(said, ['connected', 'final: Same meeting.', 'connected']);
    });
});

// ── NVIDIA NIM ───────────────────────────────────────────────────────────────

describe('NVIDIA NIM', () => {
    const start = (t, model = 'nemotron-asr-streaming') => {
        const streams = [];
        const stt = new classes.NvidiaNimStreamingSTT('k', model, () => {
            const s = Object.assign(new EventEmitter(), { sent: [], write(x) { s.sent.push(x); }, end() { s.ended = true; setTimeout(() => s.emit('end'), 5); } });
            streams.push(s);
            return s;
        });
        const m = meeting(t, stt);
        stt.start();
        return { ...m, streams };
    };
    const config = (s) => s.sent[0].streamingConfig.config;
    const heard = (s) => s.sent.slice(1).map((x) => x.audioContent[0]);
    const says = (s, words, isFinal) => s.emit('data', { results: [{ isFinal, alternatives: [{ transcript: words }] }] });

    test('a new language opens a new call; no audio is lost and the old one still says its last words', (t) => {
        const { stt, said, streams, wait } = start(t);
        const before = config(streams[0]).languageCode;
        stt.write(chunk(1));
        says(streams[0], 'and the next', false);
        stt.setRecognitionLanguage('french');
        assert.equal(streams.length, 2);
        assert.notEqual(config(streams[1]).languageCode, before);
        assert.match(config(streams[1]).languageCode, /^fr/);
        assert.ok(streams[0].ended);
        stt.write(chunk(2));
        says(streams[0], 'And the next one is.', true);
        wait(5_000);
        assert.deepEqual([heard(streams[0]), heard(streams[1])], [[1], [2]], 'every chunk once');
        assert.deepEqual(said, ['connected', 'interim: and the next', 'final: And the next one is.', 'endpoint']);
        assert.equal(streams.length, 2, 'not a lost call: nothing reconnects');
        stt.setRecognitionLanguage('french');
        assert.equal(streams.length, 2, 'the same language again changes nothing');
    });

    test('a model with one language of its own keeps its call', (t) => {
        const { stt, streams } = start(t, 'parakeet-ctc-0.6b-es');
        const own = config(streams[0]).languageCode;
        stt.setRecognitionLanguage('french');
        assert.equal(streams.length, 1);
        stt.finalize();
        assert.equal(config(streams[1]).languageCode, own);
    });

    test('a new sample rate opens a new call that knows it; the same one changes nothing', (t) => {
        const { stt, streams } = start(t);
        stt.setSampleRate(16000);
        assert.equal(streams.length, 1);
        stt.setSampleRate(48000);
        stt.write(chunk(1));
        assert.equal(streams.length, 2);
        assert.equal(config(streams[1]).sampleRateHertz, 48000);
        assert.deepEqual(heard(streams[1]), [1]);
    });

    test('a call lost in the middle of a sentence: the next one has the new language and the words said meanwhile', (t) => {
        const { stt, said, streams, wait } = start(t);
        stt.write(chunk(1));
        streams[0].emit('error', new Error('connection dropped'));
        stt.setRecognitionLanguage('french');
        stt.write(chunk(2));
        assert.equal(streams.length, 1, 'still waiting to reconnect');
        wait(1_100);
        assert.equal(streams.length, 2);
        assert.match(config(streams[1]).languageCode, /^fr/);
        assert.deepEqual(heard(streams[1]), [2]);
        assert.deepEqual(said, ['error: connection dropped']);
    });

    test('stop() while reconnecting: nothing opens and nothing is said any more', async (t) => {
        const { stt, said, streams, wait } = start(t);
        streams[0].emit('error', new Error('connection dropped'));
        stt.stop();
        await settled();
        wait(40_000);
        assert.equal(streams.length, 1);
        assert.deepEqual(said, ['error: connection dropped']);
    });

    test('the last final after stop(): kept when main reconnects the channel, not said in the next meeting', async (t) => {
        const { stt, said, streams } = start(t);
        stt.stop();
        stt.start(); // main's reconnect: in one go
        await settled();
        says(streams[0], 'Same meeting.', true);
        stt.stop();
        await settled();
        stt.start(); // the next meeting
        says(streams[1], 'Last meeting.', true);
        assert.deepEqual(said, ['final: Same meeting.', 'endpoint']);
    });
});

// ── Natively ─────────────────────────────────────────────────────────────────

describe('Natively', () => {
    const start = (t) => {
        globalThis.__sockets = [];
        const stt = new classes.NativelyProSTT('k', 'mic', { flags: { isRelayEnabled: () => false } });
        stt.setRecognitionLanguage('english-us');
        const m = meeting(t, stt);
        stt.start();
        return { ...m, sockets: globalThis.__sockets };
    };
    const opens = (s) => { s.readyState = 1; s.emit('open'); };
    const connected = (s) => json(s, { status: 'connected', provider: 'soniox' });
    const language = (s) => JSON.parse(s.sent[0]).language;
    const heard = (s) => s.sent.filter(Buffer.isBuffer).map((b) => b[0]);

    test('a language picked between the hello and the server\'s "connected" is not lost', (t) => {
        const { stt, said, sockets, wait } = start(t);
        opens(sockets[0]);
        assert.equal(language(sockets[0]), 'en-US', 'already told the old language');
        stt.write(chunk(1));
        stt.setRecognitionLanguage('french');
        connected(sockets[0]); // too late: this one is on its way out
        stt.write(chunk(2));
        wait(300);
        assert.equal(sockets.length, 2);
        opens(sockets[1]);
        assert.equal(language(sockets[1]), 'fr-FR');
        connected(sockets[1]);
        stt.write(chunk(3));
        assert.deepEqual([heard(sockets[0]), heard(sockets[1])], [[], [1, 2, 3]], 'every chunk once, in order');
        json(sockets[1], { text: 'Bonjour.', is_final: true });
        wait(5_000);
        assert.deepEqual(said, ['connected (planned)', 'final: Bonjour.']);
        assert.equal(sockets.length, 2);
    });

    test('before the hello it carries the new language, without another connection', (t) => {
        const { stt, sockets, wait } = start(t);
        stt.setRecognitionLanguage('french');
        opens(sockets[0]);
        connected(sockets[0]);
        wait(1_000);
        assert.equal(sockets.length, 1);
        assert.equal(language(sockets[0]), 'fr-FR');
    });

    test('a connection lost in the middle of a sentence, then a new language: the next one has both', (t) => {
        const { stt, sockets, wait } = start(t);
        opens(sockets[0]);
        connected(sockets[0]);
        sockets[0].readyState = 3;
        sockets[0].emit('close', 1006, Buffer.alloc(0));
        stt.write(chunk(1));
        stt.setRecognitionLanguage('french');
        wait(3_000);
        assert.equal(sockets.length, 2, 'one reconnect, not two');
        opens(sockets[1]);
        connected(sockets[1]);
        assert.equal(language(sockets[1]), 'fr-FR');
        assert.deepEqual(heard(sockets[1]), [1]);
    });

    test('stop() while it reconnects for the language: nothing opens any more', (t) => {
        const { stt, said, sockets, wait } = start(t);
        opens(sockets[0]);
        stt.setRecognitionLanguage('french');
        stt.stop();
        json(sockets[0], { text: 'Too late.', is_final: true });
        wait(40_000);
        assert.equal(sockets.length, 1);
        assert.deepEqual(said, []);
    });
});
