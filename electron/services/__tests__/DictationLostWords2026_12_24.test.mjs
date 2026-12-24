// Dictation lost words it had heard (2026-12-24):
// - The microphone failed in the middle (unplugged, headset off). The notice
//   kept saying "Listening", what was said after that went nowhere, and the
//   second press said "Copied" with the few words from before.
// - The speech connection took longer than the dictation plus 1.5 s. The wait
//   for the last words ended before the first could arrive: "Nothing to copy".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.resolve(repoRoot, 'dist-electron/electron', p);
const { DictationController } = require(dist('services/dictation/DictationController.js'));
const { liveTimingFor } = require(dist('services/dictation/dictationSession.js'));

const speech = (ms = 100) => {
    const b = Buffer.alloc(16 * ms * 2);
    for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(i % 2 ? 3000 : -3000, i * 2);
    return b;
};

/** Time that only moves when the code under test waits. */
function clock() {
    let t = 0;
    const due = [];
    return {
        now: () => t,
        in: (ms, fn) => due.push({ at: t + ms, fn }),
        sleep: async (ms) => {
            t += ms;
            for (let i; (i = due.findIndex((d) => d.at <= t)) >= 0;) due.splice(i, 1)[0].fn();
        },
    };
}

/**
 * A streaming provider: keeps the audio until its connection is up, then says
 * one word per 100 ms of speech, 300 ms after it has them.
 */
function streaming(time, { connectMs = 0, says = 'final', deaf = false } = {}) {
    const s = new EventEmitter();
    let waiting = [];
    let open = false;
    let n = 0;
    const hear = (chunk) => {
        if (deaf || !chunk.some((b) => b)) return;
        const text = `word${++n}`;
        time.in(300, () => { if (!s.stopped) s.emit('transcript', { text, isFinal: says === 'final' }); });
    };
    Object.assign(s, {
        asked: 0, stopped: false,
        setSampleRate() {},
        start() {
            const up = () => { open = true; s.emit('connected'); waiting.forEach(hear); waiting = []; };
            if (connectMs === 0) up(); else if (Number.isFinite(connectMs)) time.in(connectMs, up);
        },
        write(chunk) { if (open) hear(chunk); else waiting.push(chunk); },
        finalize() { if (open) s.asked++; },
        stop() { s.stopped = true; },
    });
    return s;
}

function rig({ platform = 'darwin', stt = {}, clip = async () => 'words from the recording', startCapture } = {}) {
    const time = clock();
    const out = { clipboard: [], notices: [], micClosed: 0, sink: null, clips: 0, stt: null };
    const c = new DictationController({
        platform,
        accelerator: () => 'CommandOrControl+Shift+D',
        isMeetingActive: () => false,
        hasProvider: () => true,
        startCapture: startCapture ?? ((sink) => { out.sink = sink; return { stop: () => { out.micClosed++; } }; }),
        createLive: () => (out.stt = streaming(time, stt)),
        liveTiming: () => liveTimingFor('deepgram'),
        transcribeClip: async (audio) => { out.clips++; return clip(audio); },
        format: async (raw) => raw,
        writeClipboard: (t) => out.clipboard.push(t),
        notify: (_n, kind) => out.notices.push(kind),
        setTimer: () => 1,
        clearTimer: () => {},
        now: time.now,
        live: { now: time.now, sleep: time.sleep },
        log: () => {},
    });
    const say = async (chunks) => { for (let i = 0; i < chunks; i++) { out.sink.onAudio(speech(), 16000); await time.sleep(100); } };
    const idle = async () => { for (let i = 0; i < 200 && c.current !== 'idle'; i++) await new Promise((r) => setImmediate(r)); };
    return { c, out, say, idle, time };
}

const lost = new Error('The requested device is no longer available');

for (const platform of ['darwin', 'win32']) {
    test(`the microphone fails while recording (${platform}): said at once, and what was heard is copied`, async () => {
        const { c, out, say, idle } = rig({ platform });
        await c.press();
        await say(5);
        out.sink.onError(lost);
        assert.deepEqual(out.notices, ['recording', 'mic-failed'], 'no "Listening" on a dead microphone');
        await idle();
        assert.equal(c.current, 'idle', 'ended without a second press');
        assert.equal(out.micClosed, 1);
        assert.deepEqual(out.clipboard, ['word1 word2 word3 word4 word5']);
        assert.deepEqual(out.notices, ['recording', 'mic-failed', 'copied']);

        await c.press();
        assert.equal(c.current, 'recording', 'the next press starts a new dictation');
    });
}

test('the microphone fails before anything was said: one notice, about the microphone', async () => {
    for (const heard of [null, Buffer.alloc(3200)]) {
        const { c, out, idle } = rig();
        await c.press();
        if (heard) out.sink.onAudio(heard, 16000);
        out.sink.onError(lost);
        out.sink.onError(lost);
        await idle();
        assert.deepEqual(out.notices, ['recording', 'mic-failed']);
        assert.deepEqual(out.clipboard, []);
    }
});

test('the saved microphone fails to open and the default one takes over: a normal dictation', async () => {
    const r = rig({ startCapture: (sink) => { r.out.sink = sink; sink.onError(lost); return { stop() {} }; } });
    await r.c.press();
    assert.equal(r.c.current, 'recording');
    await r.say(2);
    await r.c.press();
    assert.deepEqual(r.out.clipboard, ['word1 word2']);
    assert.deepEqual(r.out.notices, ['recording', 'copied']);
});

test('a microphone error after the dictation was cancelled does nothing', async () => {
    const { c, out, say } = rig();
    await c.press();
    await say(2);
    c.cancel();
    out.sink.onError(lost);
    assert.equal(c.current, 'idle');
    assert.deepEqual(out.notices, ['recording']);
    assert.deepEqual(out.clipboard, []);
});

test('the speech connection comes up after the dictation: its words are waited for', async () => {
    for (const connectMs of [900, 2_500, 4_000, 8_000]) {
        const { c, out, say, time } = rig({ stt: { connectMs } });
        await c.press();
        await say(10);
        await c.press();
        assert.deepEqual(out.clipboard, ['word1 word2 word3 word4 word5 word6 word7 word8 word9 word10'], `connected after ${connectMs} ms`);
        assert.equal(out.clips, 0, 'heard once, by one provider');
        assert.ok(out.stt.asked >= 1, 'asked for the last words once it could hear');
        assert.ok(time.now() <= Math.max(1_000, connectMs) + 2_200, `no longer than needed (${time.now()} ms)`);
    }
});

test('no connection at all: the recording goes to the next transcriber, or the notice says who did not answer', async () => {
    const other = rig({ stt: { connectMs: Infinity } });
    await other.c.press();
    await other.say(10);
    await other.c.press();
    assert.deepEqual(other.out.clipboard, ['words from the recording']);

    const alone = rig({ stt: { connectMs: Infinity }, clip: async () => { throw new Error('no transcriber available'); } });
    await alone.c.press();
    await alone.say(10);
    await alone.c.press();
    assert.deepEqual(alone.out.notices, ['recording', 'transcribe-failed'], 'not "no speech was heard"');
});

test('text that never became final is not "no speech": the recording is transcribed again', async () => {
    const { c, out, say } = rig({ stt: { says: 'interim' } });
    await c.press();
    await say(3);
    await c.press();
    assert.deepEqual(out.clipboard, ['words from the recording']);
});

test('a provider that listened all along and heard no words is believed, as before', async () => {
    const { c, out, say, time } = rig({ stt: { deaf: true } });
    await c.press();
    await say(10);
    await c.press();
    assert.deepEqual(out.notices, ['recording', 'nothing-heard']);
    assert.equal(out.clips, 0, 'noise is not sent to a second provider');
    assert.ok(time.now() < 3_000, `and nobody waits longer for it (${time.now()} ms)`);
});

test('only providers that say when they are connected are waited for', () => {
    const files = {
        natively: 'NativelyProSTT', deepgram: 'DeepgramStreamingSTT', soniox: 'SonioxStreamingSTT',
        elevenlabs: 'ElevenLabsStreamingSTT', openai: 'OpenAIStreamingSTT', qwen: 'QwenRealtimeSTT',
    };
    for (const [id, file] of Object.entries(files)) {
        assert.equal(liveTimingFor(id).saysConnected, true, id);
        assert.match(fs.readFileSync(path.join(repoRoot, 'electron/audio', `${file}.ts`), 'utf8'), /this\.emit\('connected'/, file);
    }
    // Google and NVIDIA have no such moment; the others upload, or run on this computer.
    for (const id of ['google', 'nvidia_nim', 'groq', 'azure', 'ibmwatson', 'local-whisper', 'apple-speech']) {
        assert.ok(!liveTimingFor(id).saysConnected, id);
    }
    assert.ok(!liveTimingFor('openai', { openAiCustomEndpoint: true }).saysConnected);
});
