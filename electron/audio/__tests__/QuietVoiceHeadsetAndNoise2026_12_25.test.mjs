// What the recovery of lost speech did not hear (2026-12-25).
//
//   - A quiet voice. Speech began at RMS 185, and the capture passes sound on from 59: whoever
//     sits far from the microphone got nothing back after a drop, and a dead connection was
//     never noticed. The level follows the room now, so that a fan does not count as a voice.
//   - The interviewer out of quiet loudspeakers. They were taken for a headset, and their words
//     were sent again as the user's (698 of 3,428 simulated words; loud ones 261, as now).
//   - The user's answer over a noisy line with an "okay" now and then: it did not count as
//     unanswered while the interviewer "spoke", also with a headset (697 of 3,307 words).
//   - An outage of a minute: 30 s by the clock were sent again, not 30 s of speech.
// And a noise that was heard again and had no word in it makes no new connection every
// 25 s any more, for as long as it lasts.
//
// The built modules with a fake clock. A "word" is 200 ms of its own loudness, 40 ms of them
// the room.
// Platform: shared TypeScript above the capture, no platform branch; one run covers darwin
// and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/QuietVoiceHeadsetAndNoise2026_12_25.test.mjs
import './_noNetwork.mjs';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const gap = require(path.join(REPO, 'dist-electron/electron/audio/sttGapRecovery.js'));
const { NativelyProSTT } = require(path.join(REPO, 'dist-electron/electron/audio/NativelyProSTT.js'));

const RATE = 16_000;
const ROOM = 20;
function sound(ms, level) {
    const b = Buffer.alloc((RATE * ms) / 1000 * 2);
    for (let i = 0; i < b.length; i += 2) b.writeInt16LE(level, i);
    return b;
}
/** Word n of a voice as loud as `base`, at step k of 20 ms within it. */
const word = (base, n, k) => (k % 10 < 8 ? base + (n % 50) : ROOM);
/** The words of that voice in a piece of audio: 100 ms of one loudness is one. */
function hear(pcm, base) {
    const words = [];
    let value = 0, run = 0;
    for (let i = 0; i + 1 < pcm.length; i += 2) {
        const v = pcm.readInt16LE(i);
        if (v !== value) { value = v; run = 0; }
        if (++run === RATE / 10 && v >= base && v < base + 50) words.push(v - base);
    }
    return words;
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const coded = (from, to) => range(from, to).map((n) => n % 50);
/** These are the words from `from` on without a hole, after at most `lead` older ones. How many they are. */
function assertFollows(words, from, lead) {
    const first = range(from - lead, from).find((n) => n % 50 === words[0]);
    assert.ok(first !== undefined, `starts with ${words.slice(0, 3)}, not with ${from}`);
    assert.deepEqual(words, coded(first, first + words.length - 1));
    return words.length - (from - first);
}

/** Both channels in steps of 20 ms, as the capture delivers them. */
function meeting({ transcribers = () => [], holdsEchoBack = true, online = true } = {}) {
    let now = 1_000_000;
    const timers = [];
    const out = { restarts: [] };
    const c = new gap.SttGapRecoveryCoordinator({
        transcribers,
        onRecovered: () => {},
        restartStt: (source, unanswered) => { out.restarts.push({ source, at: now, audio: Buffer.concat(unanswered()) }); if (online) c.onConnected(source, 'planned'); },
        watchdogEnabled: () => true,
        holdsEchoBack: () => holdsEchoBack,
        now: () => now,
        schedule: (fn, ms) => { const h = { fn, at: now + ms }; timers.push(h); return h; },
        cancel: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
        log: () => {},
    });
    c.startMeeting();
    const due = async () => { for (const t of timers.filter((x) => x.at <= now)) { const i = timers.indexOf(t); if (i >= 0) { timers.splice(i, 1); t.fn(); } } await c.whenIdle(); };
    const quiet = () => ROOM;
    const run = async (ms, { system = quiet, mic = quiet }) => {
        for (let k = 0; k < ms / 20; k++) { now += 20; c.onAudio('system', sound(20, system(k)), RATE); c.onAudio('mic', sound(20, mic(k)), RATE); await due(); }
    };
    /** Words from..to of a voice; text comes with each fifth, the last one final. */
    const speak = async (source, base, from, to, { text = true, ...others } = {}) => {
        for (let n = from; n <= to; n++) {
            await run(200, Object.fromEntries([[source, (k) => word(base, n, k)], ...Object.entries(others).map(([s, f]) => [s, (k) => f((n - from) * 10 + k)])]));
            if (text && (n % 5 === 0 || n === to)) c.onTranscript(source, range(from, n).map((x) => `w${x}`).join(' '), n === to);
        }
    };
    return Object.assign(Object.defineProperty(out, 'now', { get: () => now }), { c, run, speak, mic: () => out.restarts.filter((r) => r.source === 'mic') });
}

describe('a quiet voice', () => {
    for (const base of [80, 130, 400]) {
        test(`RMS ${base}: the dead connection is noticed, and all that was said goes to the next one`, async () => {
            const m = meeting();
            await m.speak('mic', base, 1, 20);
            const said = m.now;
            await m.speak('mic', base, 21, 100, { text: false });
            assert.equal(m.mic().length, 1);
            const [{ at, audio }] = m.mic();
            assert.ok(at - said <= 16_000, `after ${(at - said) / 1000} s`);
            assert.ok(assertFollows(hear(audio, base), 21, 2) >= 70);
        });

        test(`RMS ${base}: after a drop a transcriber gets every word`, async () => {
            const heard = [];
            const m = meeting({ transcribers: () => [{ id: 'x', kind: 'same-provider', transcribe: async (clip) => { heard.push(...hear(clip.pcm, base)); return 'text'; } }] });
            await m.speak('mic', base, 1, 20);
            await m.run(1_000, {});
            m.c.onProviderError('mic');
            await m.speak('mic', base, 21, 45, { text: false });
            m.c.onConnected('mic', 'closed');
            await m.run(15_000, {});
            assert.deepEqual(heard.slice(-25), coded(21, 45));
        });
    }

    test('Natively\'s full buffer gives up the pauses, not the voice', () => {
        const stt = new NativelyProSTT('fake-key', 'mic');
        stt.connect = () => {};
        stt.start();
        const log = console.log; const lines = [];
        console.log = (line) => lines.push(line);
        try {
            // 45 s, of which 25 are pauses.
            for (let n = 0; n < 100; n++) {
                for (let k = 0; k < 10; k++) stt.write(sound(20, word(80, n, k)));
                if (n % 10 === 9) for (let k = 0; k < 125; k++) stt.write(sound(20, ROOM));
            }
            assert.deepEqual(hear(Buffer.concat(stt.buffer), 80), coded(0, 99));
            // Full of words, and more come: no line for each of them.
            for (let n = 0; n < 150; n++) for (let k = 0; k < 10; k++) stt.write(sound(20, word(900, n, k)));
            const said = lines.length;
            for (let k = 0; k < 1_000; k++) stt.write(sound(20, 900));
            assert.ok(lines.length - said <= 1, `${lines.length - said} lines in 20 s`);
        } finally { console.log = log; }
        stt.stop();
    });
});

describe('a noise is not a voice', () => {
    for (const level of [70, 120, 170]) {
        test(`a fan at RMS ${level} for 10 minutes: no new connection`, async () => {
            const m = meeting();
            await m.run(600_000, { mic: () => level });
            assert.deepEqual(m.restarts.map((r) => r.source), []);
        });
    }

    test('a loud one is heard again once and known from then on, while the user talks and is silent in turn', async () => {
        const m = meeting({ holdsEchoBack: false, transcribers: () => [{ id: 'x', kind: 'same-provider', transcribe: async () => '' }] });
        const fan = (k) => 250 + (k % 7) * 3;
        for (let turn = 0; turn < 24; turn++) {
            await m.run(20_000, { mic: fan });
            await m.speak('mic', 900, 1, 25);
        }
        assert.ok(m.mic().length <= 3, `${m.mic().length} new connections in 10 minutes`);
    });

    /** Until the noise is known. */
    const known = async (options) => {
        const m = meeting(options);
        await m.run(60_000, { mic: (k) => 250 + (k % 7) * 3 });
        assert.ok(m.mic().length >= 1);
        m.restarts.length = 0;
        return m;
    };

    test('words that are no louder than it end that: the next dead connection is noticed', async () => {
        const m = await known({ holdsEchoBack: false, transcribers: () => [{ id: 'x', kind: 'same-provider', transcribe: async () => '' }] });
        await m.run(5_000, {});
        await m.speak('mic', 200, 1, 40);
        const since = m.now;
        await m.speak('mic', 200, 1, 100, { text: false });
        assert.equal(m.mic().length, 1);
        assert.ok(m.mic()[0].at - since <= 17_000);
    });

    test('a voice the next connection wrote down is none, also when nobody else can listen again', async () => {
        const m = meeting();
        await m.speak('mic', 200, 1, 20);
        await m.speak('mic', 200, 21, 100, { text: false });
        assert.equal(m.mic().length, 1);
        await m.speak('system', 900, 1, 10);
        m.c.onTranscript('mic', 'what was sent again', true);
        await m.run(12_000, {});
        await m.speak('mic', 200, 1, 100, { text: false });
        assert.equal(m.mic().length, 2, 'the second dead connection was taken for a noise');
    });
});

describe('who the microphone hears', () => {
    for (const bleed of [80, 130, 400]) {
        test(`the interviewer out of loudspeakers at RMS ${bleed}: their words do not become the user's`, async () => {
            const m = meeting();
            for (let n = 1; n <= 100; n++) {
                await m.run(200, { system: (k) => word(900, n, k), mic: (k) => word(bleed, n, k) });
                if (n % 5 === 0) m.c.onTranscript('system', range(1, n).map((x) => `w${x}`).join(' '), n % 25 === 0);
            }
            await m.run(1_000, {});
            await m.speak('mic', 1_500, 1, 90, { text: false });
            assert.ok(m.mic().length >= 1);
            assert.deepEqual(m.mic().flatMap((r) => hear(r.audio, bleed)), []);
            assert.ok(assertFollows(hear(m.mic()[0].audio, 1_500), 1, 0) >= 19, 'the user\'s own do');
        });
    }

    test('a headset, a humming line, and an "okay" every 6 s: all of the user\'s answer is sent again', async () => {
        const m = meeting();
        await m.speak('system', 900, 1, 40);
        await m.speak('mic', 1_500, 1, 20, { system: () => 400 });
        const from = m.now;
        let n = 21;
        while (n <= 130) {
            await m.speak('mic', 1_500, n, n + 27, { text: false, system: () => 400 });
            await m.speak('mic', 1_500, n + 28, n + 29, { text: false, system: () => 1_000 });
            m.c.onTranscript('system', 'okay', true);
            n += 30;
        }
        const [first] = m.mic();
        assert.ok(first && first.at - from <= 22_000, 'the dead connection was not noticed');
        assert.ok(assertFollows(hear(first.audio, 1_500), 21, 2) >= 65);
    });
});

test('a minute without a network: 30 s of speech are sent again, not 30 s of the clock', async () => {
    const m = meeting({ online: false });
    await m.speak('mic', 1_500, 1, 10);
    m.c.onProviderError('mic');
    for (let n = 11; n <= 110; n += 20) {
        await m.speak('mic', 1_500, n, n + 19, { text: false });
        await m.run(8_000, {});
    }
    const audio = Buffer.concat(m.c.getTracker('mic').unansweredAudio(m.now));
    assert.equal(assertFollows(hear(audio, 1_500), 11, 10), 100);
});
