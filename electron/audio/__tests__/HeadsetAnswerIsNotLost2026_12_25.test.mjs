// The user answers and their connection has died without a word (2026-12-25).
//
//   - Natively's relay takes no microphone while the interviewer speaks, so their voice does
//     not count as unanswered speech. Every sound on their line counted as their voice: while
//     they typed, or their line was noisy, a dead microphone connection was not noticed and
//     the whole answer was lost (108 of 144 simulated words; 3.3.3: 53).
//   - A restart sent the last words of a finished sentence again: they came twice.
//   - A question asked in an outage after a noise came 87 s late instead of 9.
//   - After an hour asleep the words before it came a second time.
//   - Another language, picked because no text came: what was said until then went with the
//     old connection.
//   - 30 s of audio wait for Natively's next connection. Silence took half of them, and words
//     were dropped for it.
//
// The built modules with a fake clock; a "word" is 200 ms of its own loudness.
// Platform: shared TypeScript above the capture, no platform branch; one run covers darwin
// and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/HeadsetAnswerIsNotLost2026_12_25.test.mjs
import './_noNetwork.mjs';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const gap = require(path.join(REPO, 'dist-electron/electron/audio/sttGapRecovery.js'));
const { NativelyProSTT } = require(path.join(REPO, 'dist-electron/electron/audio/NativelyProSTT.js'));

const RATE = 16_000;
const CLICK = 700;
const loudness = (n) => 1000 + n * 10;
function sound(ms, level) {
    const b = Buffer.alloc((RATE * ms) / 1000 * 2);
    for (let i = 0; i < b.length; i += 2) b.writeInt16LE(level, i);
    return b;
}
/** The words in a piece of audio: 100 ms of one loudness is one. */
function hear(pcm) {
    const words = [];
    let value = 0, run = 0;
    for (let i = 0; i + 1 < pcm.length; i += 2) {
        const v = pcm.readInt16LE(i);
        if (v !== value) { value = v; run = 0; }
        if (++run === RATE / 10 && v >= 1000) words.push((v - 1000) / 10);
    }
    return words;
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const w = (from, to) => range(from, to).map((n) => `w${n}`).join(' ');

/** Both channels in steps of 20 ms, as the capture delivers them. */
function meeting({ transcribers = () => [], holdsEchoBack = true } = {}) {
    let now = 1_000_000;
    const timers = [];
    const out = { restarts: [], lines: [] };
    const c = new gap.SttGapRecoveryCoordinator({
        transcribers,
        onRecovered: (seg) => out.lines.push({ ...seg, cameAt: now }),
        restartStt: (source, unanswered) => { out.restarts.push({ source, at: now, handed: hear(Buffer.concat(unanswered())) }); out.onRestart?.(source); },
        watchdogEnabled: () => true,
        holdsEchoBack: () => holdsEchoBack,
        now: () => now,
        schedule: (fn, ms) => { const h = { fn, at: now + ms }; timers.push(h); return h; },
        cancel: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
        log: () => {},
    });
    c.startMeeting();
    const due = async () => { for (const t of timers.filter((x) => x.at <= now)) { const i = timers.indexOf(t); if (i >= 0) { timers.splice(i, 1); t.fn(); } } await c.whenIdle(); };
    /** `system` and `mic` give the loudness at each step of 20 ms; null: the user is muted in the meeting app. */
    const run = async (steps, system, mic) => { for (let k = 0; k < steps; k++) { now += 20; c.onAudio('system', sound(20, system(k)), RATE); const level = mic(k); c.onAudio('mic', sound(20, level ?? 0), RATE, level === null); await due(); } };
    const words = (from) => (k) => loudness(from + Math.floor(k / 10));
    return Object.assign(Object.defineProperty(out, 'now', { get: () => now }), {
        c, run, words, skip: (ms) => { now += ms; },
        /** The interviewer asks; their text comes with each fifth word, the last one final. The microphone hears it only on loudspeakers. */
        async question(from, to, { loudspeakers = false, text = true, muted = false } = {}) {
            for (let n = from; n <= to; n++) {
                await run(10, () => loudness(n), () => (muted ? null : loudspeakers ? loudness(n) : 0));
                if (text && (n % 5 === 0 || n === to)) c.onTranscript('system', w(from, n), n === to);
            }
        },
        /** The user answers with words from..to while the interviewer's line has `noise(k)`. */
        answer: (from, to, noise = () => 0) => run((to - from + 1) * 10, noise, words(from)),
        mic: () => out.restarts.filter((r) => r.source === 'mic'),
    });
}

/** Two clicks of 20 ms a second, and somebody who types faster. */
const typing = (k) => (k % 25 === 0 ? CLICK : 0);
const fastTyping = (k) => (k % 10 === 0 ? CLICK : 0);
const hum = () => CLICK;

describe('with a headset the microphone has only the user\'s voice', () => {
    for (const [name, noise] of [['nothing', () => 0], ['typing', typing], ['fast typing', fastTyping], ['a steady noise', hum]]) {
        test(`${name} on the interviewer's line: the dead connection is noticed, and all of the answer goes to the next`, async () => {
            const m = meeting();
            await m.question(1, 20);
            await m.answer(101, 110, noise);
            m.c.onTranscript('mic', w(101, 110), true);
            await m.answer(111, 240, noise);   // nothing comes of it any more
            assert.equal(m.mic().length, 1);
            const { at, handed } = m.mic()[0];
            assert.ok(at - 1_000_000 < 32_000, `after ${(at - 1_000_000) / 1000} s`);
            assert.ok(handed[0] >= 109, `0.3 s of what has come as text at most: from word ${handed[0]}`);
            assert.deepEqual(handed, range(handed[0], handed.at(-1)));
            assert.ok(handed.length >= 70, `${handed.length} words`);
        });
    }

    test('"mm-hm" and a short word from the interviewer in between cut no hole into it', async () => {
        const m = meeting();
        await m.question(1, 20);
        await m.answer(101, 110);
        m.c.onTranscript('mic', w(101, 110), true);
        for (let n = 111; n <= 190; n += 20) {
            await m.answer(n, n + 1, () => loudness(500));
            m.c.onTranscript('system', 'mm-hm', true);
            await m.answer(n + 2, n + 19);
        }
        const { handed } = m.mic()[0];
        assert.ok(handed[0] >= 109 && handed.at(-1) >= 180, `${handed[0]} to ${handed.at(-1)}`);
        assert.deepEqual(handed, range(handed[0], handed.at(-1)));
    });
});

describe('on loudspeakers it has the interviewer\'s as well', () => {
    test('their words are left out of what is sent again, and the user\'s are not', async () => {
        const m = meeting();
        await m.question(1, 30, { loudspeakers: true });
        await m.answer(101, 110);
        m.c.onTranscript('mic', w(101, 110), true);
        await m.run(40, () => 0, () => 0);
        await m.answer(111, 140);
        await m.question(31, 50, { loudspeakers: true });
        await m.run(40, () => 0, () => 0);
        await m.answer(141, 200);
        const { handed } = m.mic()[0];
        assert.deepEqual(handed.filter((n) => n < 100), []);
        assert.deepEqual(handed.filter((n) => n > 110 && n <= 140), range(111, 140));
    });

    test('also when their own connection died in the same moment, so that no text shows it is a voice', async () => {
        const m = meeting();
        await m.question(1, 30, { loudspeakers: true });
        await m.answer(101, 110);
        m.c.onTranscript('mic', w(101, 110), true);
        await m.question(31, 200, { loudspeakers: true, text: false });
        assert.ok(m.mic().length >= 1);
        assert.deepEqual(m.mic().flatMap((r) => r.handed).filter((n) => n < 100), [], 'the interviewer is not the user');
    });
});

test('a restart after a finished sentence: its last words do not come a second time', async () => {
    const m = meeting();
    await m.question(1, 20);
    await m.run(900, hum, () => 0);
    const [first] = m.restarts;
    assert.equal(first.source, 'system');
    assert.ok(first.handed.filter((n) => n <= 20).length <= 2, `again: ${first.handed}`);
    // In the middle of one the last words may not be in its text yet.
    const open = meeting();
    await open.question(1, 20, { text: false });
    open.c.onTranscript('system', w(1, 14), false);
    await open.run(900, hum, () => 0);
    assert.deepEqual(open.restarts[0].handed.slice(-6), range(15, 20));
});

test('noise until the network went: the question asked while it was away comes 8 s after it is back', async () => {
    const hears = { id: 'x', kind: 'same-provider', transcribe: async (clip) => hear(clip.pcm).map((n) => `w${n}`).join(' ') };
    const m = meeting({ holdsEchoBack: false, transcribers: () => [hears] });
    m.onRestart = (source) => m.c.onConnected(source, 'planned');
    await m.question(1, 10);
    await m.run(3_500, hum, () => 0);
    assert.ok(m.restarts.length >= 2, 'the noise stalled it again and again');
    m.c.onProviderError('system');
    await m.question(11, 40, { text: false });
    await m.run(250, hum, () => 0);
    m.c.onConnected('system', 'closed');
    const back = m.now;
    await m.run(600, hum, () => 0);
    const line = m.lines.find((l) => l.text.includes('w40'));
    assert.ok(line, 'the question is in the transcript');
    assert.ok(line.cameAt - back <= 9_000, `${(line.cameAt - back) / 1000} s`);
});

test('an hour asleep: the words before it are known, and do not come again', async () => {
    const hears = { id: 'x', kind: 'same-provider', transcribe: async (clip) => hear(clip.pcm).map((n) => `w${n}`).join(' ') };
    const m = meeting({ holdsEchoBack: false, transcribers: () => [hears] });
    await m.question(1, 20);
    m.skip(3_600_000);
    m.c.onProviderError('system');
    m.c.onConnected('system', 'closed');
    await m.question(21, 30);
    await m.run(600, () => 0, () => 0);
    assert.deepEqual(m.lines.flatMap((l) => l.text.split(' ')), []);
});

describe('another language', () => {
    test('what was said without a text goes to the connection that speaks it', async () => {
        const m = meeting();
        await m.question(1, 20, { text: false });
        assert.equal(m.restarts.length, 0, 'too early for the watchdog');
        m.c.onLanguageChanged('system');
        m.c.onLanguageChanged('mic');
        assert.deepEqual(m.restarts.map((r) => r.source), ['system'], 'the user said nothing');
        assert.deepEqual(m.restarts[0].handed, range(1, 20));
    });

    test('nothing is said twice when the text is up to date', async () => {
        const m = meeting();
        await m.question(1, 20);
        m.c.onLanguageChanged('system');
        await m.answer(101, 104);
        m.c.onTranscript('mic', w(101, 104), false);
        m.c.onLanguageChanged('mic');
        assert.deepEqual(m.restarts, []);
    });

    test('two changes in a row: the second connection gets it as well', async () => {
        const m = meeting();
        await m.question(1, 20, { text: false });
        m.c.onLanguageChanged('system');
        m.c.onLanguageChanged('system');
        assert.equal(m.restarts.length, 1, 'still waiting for its connection');
        m.c.onConnected('system', 'planned');
        m.c.onLanguageChanged('system');
        assert.equal(m.restarts.length, 2);
        assert.deepEqual(m.restarts[1].handed, range(1, 20));
    });

    test('main tells the recovery after the provider has the new language, for both channels', () => {
        const main = fs.readFileSync(path.join(REPO, 'electron/main.ts'), 'utf8');
        const body = /public setRecognitionLanguage\(key: string\): void \{([\s\S]*?)\n  \}/.exec(main)[1];
        const at = (s) => { const i = body.indexOf(s); assert.ok(i > 0, s); return i; };
        assert.ok(at('this.googleSTT?.setRecognitionLanguage(key)') < at("this.sttGap.onLanguageChanged('system')"));
        assert.ok(at('this.googleSTT_User?.setRecognitionLanguage(key)') < at("this.sttGap.onLanguageChanged('mic')"));
    });
});

describe('30 s of audio wait for Natively\'s next connection', () => {
    function waiting() {
        const stt = new NativelyProSTT('fake-key', 'mic');
        stt.connect = () => {};
        const lost = [];
        stt.on('buffer-overflow', () => lost.push(1));
        stt.start();
        return { stt, lost, words: () => hear(Buffer.concat(stt.buffer)) };
    }

    test('45 s of which half is silence: every word is there, and nothing is reported as lost', () => {
        const { stt, lost, words } = waiting();
        let n = 0;
        for (let block = 0; block < 9; block++) {
            for (let i = 0; i < 12; i++) { n++; for (let k = 0; k < 10; k++) stt.write(sound(20, loudness(n))); }
            for (let k = 0; k < 130; k++) stt.write(sound(20, 20));
        }
        assert.deepEqual(words(), range(1, 108));
        assert.deepEqual(lost, []);
        assert.ok(stt.bufferedBytes <= RATE * 2 * 30);
        assert.equal(stt.bufferedBytes, stt.buffer.reduce((sum, b) => sum + b.length, 0));
        // A pause stays long enough to end a sentence.
        const quiet = stt.buffer.map((b) => gap.pcmRms(b) < 100);
        assert.ok(quiet.join('').includes('true'.repeat(35)));
        stt.stop();
    });

    test('45 s of words: the newest 30 s stay, and the loss is told once', () => {
        const { stt, lost, words } = waiting();
        for (let n = 1; n <= 225; n++) for (let k = 0; k < 10; k++) stt.write(sound(20, loudness(n)));
        assert.deepEqual(words(), range(76, 225));
        assert.deepEqual(lost, [1]);
        stt.stop();
    });

    test('a full buffer is looked through once a second, not with every piece', () => {
        const { stt } = waiting();
        for (let k = 0; k < 1_500; k++) stt.write(sound(20, 2_000));
        const filter = Array.prototype.filter; let looked = 0;
        Array.prototype.filter = function (...a) { if (this === stt.buffer) looked++; return filter.apply(this, a); };
        try { for (let k = 0; k < 500; k++) stt.write(sound(20, 2_000)); } finally { Array.prototype.filter = filter; }
        assert.ok(looked >= 9 && looked <= 11, `${looked} times in 10 s`);
        stt.stop();
    });
});

describe('no headset (2026-12-26)', () => {
    test('muted on loudspeakers while the interviewer speaks: afterwards their voice is not sent again as the user\'s', async () => {
        const m = meeting();
        await m.question(1, 40, { loudspeakers: true });
        await m.answer(901, 910);
        m.c.onTranscript('mic', w(901, 910), true);
        await m.question(41, 200, { loudspeakers: true, muted: true });
        for (let n = 201; n < 520; n += 40) { await m.question(n, n + 39, { loudspeakers: true }); await m.run(50, () => 0, () => 0); }
        assert.deepEqual(m.mic(), []);
    });

    test('a headset taken off in the middle of the meeting: neither', async () => {
        const m = meeting();
        await m.question(1, 200);
        await m.answer(901, 910);
        m.c.onTranscript('mic', w(901, 910), true);
        m.c.outputChanged?.();
        for (let n = 201; n < 520; n += 40) { await m.question(n, n + 39, { loudspeakers: true }); await m.run(50, () => 0, () => 0); }
        assert.deepEqual(m.mic(), []);
    });

    test('muted now and then with a headset, the dead connection is still noticed', async () => {
        const m = meeting();
        await m.question(1, 40);
        await m.question(41, 80, { muted: true });
        await m.answer(101, 110);
        m.c.onTranscript('mic', w(101, 110), true);
        await m.answer(111, 240, hum);
        assert.equal(m.mic().length, 1);
        assert.ok(m.mic()[0].handed.length >= 70);
    });
});

test('main: every change of where the meeting plays is told, also with a picked output device', () => {
    const text = fs.readFileSync(path.join(REPO, 'dist-electron/electron/main.js'), 'utf8');
    const method = text.match(/\n( *)noteWhereItPlays\(\w+\) \{[\s\S]*?\n\1\}/)[0];
    const Watcher = new Function(`return class { ${method} }`)();
    let id = 'headset', told = 0;
    const main = Object.assign(new Watcher(), { _playsOnId: 'headset', sttGap: { outputChanged: () => told++ } });
    const native = { getDefaultOutputDeviceId: () => { if (id === null) throw new Error('changing'); return id; } };
    for (const now of ['headset', null, '', 'speakers', 'speakers', 'headset']) { id = now; main.noteWhereItPlays(native); }
    assert.equal(told, 2);
    const source = fs.readFileSync(path.join(REPO, 'electron/main.ts'), 'utf8');
    const tick = source.slice(source.indexOf('this._defaultOutputWatcherInterval = setInterval'));
    assert.ok(tick.indexOf('this.noteWhereItPlays(') < tick.indexOf('if (systemAudioForceSck()) return;'), 'before the returns for ScreenCaptureKit and a picked device');
    assert.ok(tick.indexOf('this.noteWhereItPlays(') < tick.indexOf('if (this._lastRequestedOutputDeviceId)'));
});
