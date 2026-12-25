// What was said while a speech connection was gone (2026-12-25).
//
//   - The sentence on screen when the connection broke never got its final line:
//     it vanished, with Natively (which cannot be asked again) for good.
//   - The hole closed only with the next text. Who asked a question during it
//     then waits for the answer and says nothing, so the question came into the
//     transcript when they spoke again, too late to be answered.
//   - Pieces were tried once. With the network gone again at that moment they
//     were dropped.
//   - A recovered line repeated words of its neighbours, stood in front of the
//     sentence it continues, or (microphone) was the interviewer's voice out of
//     the loudspeakers.
//   - The watchdog's restart emptied the audio waiting for a connection, which
//     Natively's next connection needed.
//
// And what a review of that recovery found the same day: Natively's own relay takes no
// microphone while the interviewer speaks, so on loudspeakers the watchdog took every
// longer talk for a dead connection, and sent the talk again, into the user's channel;
// a connection was stopped before it could answer; noise was heard twice for an hour.
//
// The built module with a fake clock. A "word" is 200 ms of its own loudness, so
// the fake transcribers really hear the audio they are given.
//
// Platform: shared TypeScript above the capture, no platform branch; one run
// covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/SpeechOutageLosesNothing2026_12_25.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const gap = require(path.join(REPO, 'dist-electron/electron/audio/sttGapRecovery.js'));
const { SessionTracker } = require(path.join(REPO, 'dist-electron/electron/SessionTracker.js'));
const D = gap.GAP_DEFAULTS;

const RATE = 16_000;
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
        if (++run === RATE / 10 && v >= 1000) words.push(`w${(v - 1000) / 10}`);
    }
    return words.join(' ');
}
const w = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `w${from + i}`).join(' ');

function meeting({ online = () => true, transcribers, saysWhenOpen, holdsEchoBack, watchdog = true, options } = {}) {
    let now = 1_000_000;
    const timers = [];
    const out = { lines: [], restarts: [], tried: 0, handed: [] };
    const c = new gap.SttGapRecoveryCoordinator({
        transcribers: transcribers ?? (() => [{ id: 'x', kind: 'same-provider', async transcribe(clip) { out.tried++; if (!online()) throw new Error('offline'); return hear(clip.pcm); } }]),
        onRecovered: (seg) => out.lines.push({ ...seg, how: 'recovered', cameAt: now }),
        onCutOff: (source, line) => out.lines.push({ source, ...line, timestamp: line.late ? line.atMs : now, how: 'cut off', cameAt: now }),
        restartStt: (source, unanswered) => { out.restarts.push(now); out.handed.push(unanswered()); out.onRestart?.(); },
        watchdogEnabled: () => watchdog,
        saysWhenOpen: saysWhenOpen && (() => saysWhenOpen.now),
        holdsEchoBack: () => !!holdsEchoBack,
        now: () => now,
        schedule: (fn, ms) => { const h = { fn, at: now + ms }; timers.push(h); return h; },
        cancel: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
        log: () => {},
    }, options ?? {});
    c.startMeeting();
    const due = async () => { for (const t of timers.filter((x) => x.at <= now)) { const i = timers.indexOf(t); if (i >= 0) { timers.splice(i, 1); t.fn(); } } await c.whenIdle(); };
    return Object.assign(Object.defineProperty(out, 'now', { get: () => now }), {
        c,
        /** Words said on a channel, 200 ms each. */
        async say(from, to, source = 'system') { for (let n = from; n <= to; n++) for (let k = 0; k < 10; k++) { now += 20; c.onAudio(source, sound(20, loudness(n)), RATE); await due(); } },
        /** The interviewer talks, on the system channel and out of the loudspeakers into the microphone; their text comes every second. */
        async loudspeakers(from, to, { text = true } = {}) {
            for (let n = from; n <= to; n++) {
                for (let k = 0; k < 10; k++) { now += 20; c.onAudio('system', sound(20, loudness(n)), RATE); c.onAudio('mic', sound(20, loudness(n)), RATE); await due(); }
                if (text && n % 5 === 0) c.onTranscript('system', w(Math.max(from, n - 19), n), n % 20 === 0);
            }
        },
        async quiet(ms, source = 'system') { for (let t = 0; t < ms; t += 100) { now += 100; c.onAudio(source, sound(100, 0), RATE); await due(); } },
        said: (source = 'system') => out.lines.filter((l) => l.source === source).sort((a, b) => a.timestamp - b.timestamp).map((l) => l.text),
    });
}

describe('the sentence on screen when its connection is lost', () => {
    test('an error: it becomes a line after 3 s, once', async () => {
        const m = meeting();
        await m.say(1, 5);
        m.c.onTranscript('system', w(1, 5), false);
        m.c.onProviderError('system');
        await m.quiet(2_900);
        assert.deepEqual(m.said(), [], 'the connection may have survived the error, and the final still come');
        await m.quiet(200);
        assert.deepEqual(m.said(), [w(1, 5)]);
        assert.equal(m.lines[0].late, false);
        m.c.onProviderError('system');
        await m.quiet(5_000);
        assert.equal(m.lines.length, 1);
    });

    test('its final comes after all: no second line', async () => {
        const m = meeting();
        await m.say(1, 5);
        m.c.onTranscript('system', w(1, 5), false);
        m.c.onProviderError('system');
        await m.quiet(1_000);
        m.c.onTranscript('system', w(1, 6), true);
        await m.quiet(20_000);
        assert.deepEqual(m.said(), []);
    });

    for (const [reopen, kept] of [['closed', true], ['unknown', true], ['planned', false], ['idle', false], ['none', false], [undefined, false]]) {
        test(`a new connection that says "${reopen}": ${kept ? 'kept, and the hole is looked at' : 'nothing was lost'}`, async () => {
            const m = meeting();
            await m.say(1, 5);
            m.c.onTranscript('system', w(1, 5), false);
            m.c.onConnected('system', reopen);
            assert.deepEqual(m.said(), kept ? [w(1, 5)] : []);
            assert.equal(!!m.c.getOutage('system'), kept);
        });
    }

    // Our own server restarts at every deploy and says so ("planned"). The sentence being said
    // then vanished: nobody took it for a loss (12 simulated restarts: 46 words, now none).
    test('"planned" by the server, in the middle of a sentence: as lost as any other', async () => {
        const m = meeting();
        await m.say(1, 5);
        m.c.onTranscript('system', w(1, 5), false);
        await m.say(6, 7);
        m.c.onConnected('system', 'planned', true);
        assert.deepEqual(m.said(), [w(1, 5)]);
        await m.quiet(10_000);
        assert.deepEqual(m.said(), [w(1, 5), w(6, 7)], 'and what was said after the last text is heard once more');
    });

    test('ended by the server after ten minutes without a word: nothing to look for', async () => {
        const m = meeting();
        await m.quiet(5_000);
        m.c.onConnected('system', 'idle', true);
        assert.equal(m.c.getOutage('system'), null);
    });

    test('a connection that answers no more: kept at the restart, at the time it was said', async () => {
        const m = meeting();
        await m.say(1, 5);
        m.c.onTranscript('system', w(1, 5), false);
        const heardAt = m.now;
        await m.say(6, 100);
        assert.equal(m.restarts.length, 1);
        assert.deepEqual(m.lines.map((l) => [l.text, l.late, l.timestamp]), [[w(1, 5), true, heardAt]]);
    });

    test('one or two words, or text the provider took back long ago, are no sentence', async () => {
        const m = meeting({ watchdog: false });
        m.c.onTranscript('system', 'uh yes', false);
        m.c.onConnected('system', 'closed');
        m.c.onTranscript('system', 'this was a noise', false);
        await m.quiet(31_000);
        m.c.onConnected('system', 'closed');
        assert.deepEqual(m.said(), []);
    });

    test('the first text after the outage goes on with the sentence, or is another one', async () => {
        for (const [first, kept] of [[w(1, 7), []], [w(6, 8), [w(1, 5)]]]) {
            const m = meeting();
            await m.say(1, 5);
            m.c.onTranscript('system', w(1, 5), false);
            m.c.onProviderError('system');
            await m.quiet(500);
            m.c.onTranscript('system', first, false);
            assert.deepEqual(m.said(), kept);
        }
    });

    test('Stop does not save it a second time', () => {
        const s = new SessionTracker();
        const at = Date.now();
        s.handleTranscript({ speaker: 'interviewer', text: 'and what would you say is', timestamp: at, final: false, origin: 'stt' });
        s.insertRecoveredTranscript({ speaker: 'interviewer', text: 'and what would you say is', timestamp: at, final: true, marker: 'recovered', origin: 'stt' });
        s.flushInterimTranscript();
        assert.deepEqual(s.getFullTranscript().map((x) => x.text), ['and what would you say is']);
    });
});

describe('a question asked during the outage, then silence', () => {
    test('comes 8 s after the connection is back, not with the next words', async () => {
        const m = meeting();
        await m.say(1, 5);
        m.c.onTranscript('system', w(1, 5), true);
        m.c.onProviderError('system');
        await m.quiet(1_000);
        await m.say(6, 15);
        await m.quiet(8_000);
        const back = m.now;
        m.c.onConnected('system', 'closed');
        await m.quiet(7_800);
        assert.deepEqual(m.said(), []);
        await m.quiet(400);
        assert.deepEqual(m.said(), [w(6, 15)]);
        assert.ok(m.lines[0].cameAt - back <= D.settleMs + 200);
        await m.quiet(60_000);
        m.c.onTranscript('system', w(20, 24), true);
        await m.quiet(20_000);
        assert.deepEqual(m.said(), [w(6, 15)], 'and not once more when they go on');
    });

    test('the connection is lost again before that: it waits for the next one', async () => {
        const m = meeting();
        m.c.onProviderError('system');
        await m.say(1, 10);
        m.c.onConnected('system', 'closed');
        await m.quiet(4_000);
        m.c.onProviderError('system');
        await m.quiet(10_000);
        assert.deepEqual([m.said(), m.tried], [[], 0]);
        m.c.onConnected('system', 'closed');
        await m.quiet(9_000);
        assert.deepEqual(m.said(), [w(1, 10)]);
    });

    test('Google and NVIDIA cannot say that they are open: 30 s without another error, longer than their connect may hang', async () => {
        const m = meeting({ saysWhenOpen: { now: false } });
        m.c.onProviderError('system');
        await m.say(1, 10);
        await m.quiet(15_000);
        m.c.onProviderError('system');
        await m.quiet(29_000);
        assert.deepEqual(m.said(), []);
        await m.quiet(2_000);
        assert.deepEqual(m.said(), [w(1, 10)]);
        for (const id of ['google', 'nvidia_nim']) assert.equal(gap.SAYS_WHEN_OPEN.has(id), false);
    });
});

describe('the network goes again while the pieces are being asked for', () => {
    test('they are tried again after 20, 40 and 80 s, and come in order', async () => {
        let up = false;
        const m = meeting({ online: () => up });
        m.c.onProviderError('system');
        for (let i = 0; i < 4; i++) { await m.say(1 + i * 10, 10 + i * 10); await m.quiet(1_500); }
        m.c.onTranscript('system', 'hello again', true);
        await m.quiet(9_000);
        assert.equal(m.tried, 2, 'two in a row: it is not the clip');
        await m.quiet(20_000);
        assert.equal(m.tried, 4);
        up = true;
        await m.quiet(41_000);
        assert.deepEqual(m.said(), [w(1, 10), w(11, 20), w(21, 30), w(31, 40)]);
    });

    test('three times, then no more; and nothing after the meeting', async () => {
        const m = meeting({ online: () => false });
        m.c.onProviderError('system');
        await m.say(1, 10);
        m.c.onTranscript('system', 'hello again', true);
        await m.quiet(300_000);
        assert.equal(m.tried, 4);

        const ended = meeting({ online: () => false });
        ended.c.onProviderError('system');
        await ended.say(1, 10);
        ended.c.onTranscript('system', 'hello again', true);
        await ended.quiet(9_000);
        ended.c.endMeeting();
        await ended.quiet(200_000);
        assert.equal(ended.tried, 1);
    });

    test('one piece a transcriber refuses does not hold up the others', async () => {
        const m = meeting({ transcribers: () => [{ id: 'x', kind: 'cloud', async transcribe(clip) { const t = hear(clip.pcm); if (t.startsWith('w1 ')) throw new Error('refused'); return t; } }] });
        m.c.onProviderError('system');
        for (let i = 0; i < 3; i++) { await m.say(1 + i * 10, 10 + i * 10); await m.quiet(1_500); }
        m.c.onTranscript('system', 'hello again', true);
        await m.quiet(9_000);
        assert.deepEqual(m.said(), [w(11, 20), w(21, 30)]);
    });

    test('a second hearing that never got a connection heard nothing; one that did, and is silent, heard no words', async () => {
        const make = (connects) => () => {
            const on = {};
            return { on: (e, f) => { on[e] = f; }, setSampleRate() {}, start() { if (connects) on.connected?.(); }, write() {}, stop() {} };
        };
        let clock = 0;
        const time = { now: () => clock, sleep: async (ms) => { clock += ms; }, saysWhenOpen: true };
        const clip = { pcm: sound(2_000, 3000), sampleRate: RATE, startMs: 0, endMs: 2_000 };
        await assert.rejects(gap.createReplayTranscriber('deepgram', 'same-provider', make(false), time).transcribe(clip), /no connection/);
        assert.equal(await gap.createReplayTranscriber('deepgram', 'same-provider', make(true), time).transcribe(clip), '');
        assert.equal(await gap.createReplayTranscriber('groq', 'cloud', make(false), { ...time, saysWhenOpen: false }).transcribe(clip), '', 'an upload has no connection to wait for');
    });
});

describe('a recovered line among the live ones', () => {
    test('the words its neighbours have are left out, also when one was heard differently', () => {
        const cases = [
            ['w4 w5 w6 w7', 'w1 w2 w3 w4 w5', 'w9', 'w6 w7'],
            ['w5 w6 w7 w8 w9', 'w1', 'w8 w9 w10', 'w5 w6 w7'],
            ['And what is your current, uh, notice period?', 'So tell me, what is your current', '', 'uh, notice period?'],
            ['one of the four people on my team', 'and I was one of the for people', '', 'on my team'],
            ['w5 w6', 'w4 w5 w6', '', ''],
            ['w5 w6 w7', 'w1 w2', 'w9 w10', 'w5 w6 w7'],
            ['the next one', 'he saw the', '', 'the next one'],   // one common word proves nothing
            ['您能介绍一下您的团队吗', '请问您能介绍一下', '', '您的团队吗'],
        ];
        for (const [text, before, after, want] of cases) assert.equal(gap.withoutRepeats(text, before, after), want, `${before} | ${text} | ${after}`);
    });

    test('it stands behind the sentence it continues, whatever the clocks say', async () => {
        const m = meeting({ watchdog: false });
        await m.say(1, 8);
        m.c.onTranscript('system', w(1, 5), false);   // the last words are not in it yet
        m.c.onProviderError('system');
        await m.say(9, 20);
        await m.quiet(1_000);
        m.c.onTranscript('system', w(30, 33), true);
        await m.quiet(9_000);
        assert.deepEqual(m.said(), [w(1, 5), w(6, 20)]);
    });

    test('a sentence that is on screen while its audio is recovered is not said twice', async () => {
        const m = meeting({ watchdog: false });
        m.c.onProviderError('system');
        await m.say(1, 10);
        await m.quiet(1_500);
        await m.say(11, 20);
        await m.quiet(1_500);
        m.c.onTranscript('system', w(11, 13), false);
        await m.quiet(7_000);
        m.c.onTranscript('system', w(11, 20), false);   // still being written down
        await m.quiet(2_000);
        assert.deepEqual(m.said(), [w(1, 10)]);
    });

    test('the interviewer out of the loudspeakers is not the user', async () => {
        const m = meeting({ watchdog: false });
        m.c.onProviderError('mic');
        m.c.onProviderError('system');
        for (let n = 1; n <= 10; n++) { await m.say(n, n, 'system'); m.c.onAudio('mic', sound(200, loudness(n)), RATE); }
        await m.quiet(1_500); await m.quiet(1_500, 'mic');
        await m.say(41, 48, 'mic');
        await m.quiet(1_500, 'mic');
        m.c.onTranscript('mic', 'and that is it', true);      // the user speaks first
        m.c.onTranscript('system', 'I see thank you', true);
        await m.quiet(9_000);
        assert.deepEqual(m.said('system'), [w(1, 10)]);
        assert.deepEqual(m.said('mic'), [w(41, 48)]);
    });
});

test('a clip that gets too long is cut in a breath, not in a word', () => {
    // A minute without a pause of 0.8 s: words of 200 ms, and 200 ms of breath after every twelfth.
    const frames = [];
    let at = 0;
    const add = (n) => { for (let k = 0; k < 10; k++) { const pcm = sound(20, n ? loudness(n) : 0); frames.push({ pcm, sampleRate: RATE, startMs: at, durMs: 20, rms: gap.pcmRms(pcm) }); at += 20; } };
    for (let n = 1; n <= 300; n++) { add(n); if (n % 12 === 0) add(0); }
    const clips = gap.splitIntoSpeechClips(frames);
    assert.equal(clips.length, 3);
    assert.ok(clips.every((c) => c.endMs - c.startMs <= 25_020), 'none longer than before');
    assert.deepEqual(clips.map((c) => hear(c.pcm)).join(' '), w(1, 300));
    for (const c of clips.slice(0, -1)) assert.equal(+hear(c.pcm).split(' ').at(-1).slice(1) % 12, 0, 'after a breath');
    assert.equal(clips.reduce((ms, c) => ms + c.speechMs, 0), 60_000, 'no sound left out, none twice');
    // One level all through: as long as it was allowed to be before.
    const hum = Array.from({ length: 3_000 }, (_, i) => ({ pcm: sound(20, 900), sampleRate: RATE, startMs: i * 20, durMs: 20, rms: 900 }));
    const cut = gap.splitIntoSpeechClips(hum);
    assert.equal(cut.reduce((ms, c) => ms + c.endMs - c.startMs, 0), 60_000);
    assert.deepEqual(cut.map((c) => c.endMs - c.startMs), [25_000, 25_000, 10_000]);
});

describe('a provider that cannot be asked again (Natively)', () => {
    const nobody = { transcribers: () => [] };
    const heard = (pieces) => hear(Buffer.concat(pieces));

    test('a connection that answers no more: its successor gets what it swallowed', async () => {
        const m = meeting(nobody);
        await m.say(1, 5);
        await m.quiet(1_600);
        m.c.onTranscript('system', w(1, 5), true);
        const heardAt = m.now;
        await m.say(6, 90);
        assert.equal(m.restarts.length, 1);
        assert.equal(heard(m.handed[0]), w(6, 5 + Math.round((m.restarts[0] - heardAt) / 200)), 'every word up to the restart, none before');
        assert.ok(m.handed[0].every((b) => b.length <= RATE * 2 / 5), 'in small pieces, as the capture sends them');
    });

    test('an outage that began with an error: the restart empties what waited, so it is handed over again, until a connection has had it', async () => {
        const m = meeting(nobody);
        await m.say(1, 5);
        await m.quiet(1_600);
        m.c.onTranscript('system', w(1, 5), true);
        m.c.onProviderError('system');
        await m.say(6, 80);
        assert.equal(heard(m.handed[0]).split(' ')[0], 'w6');
        await m.say(81, 240);
        assert.equal(m.handed.length, 2);
        const again = heard(m.handed[1]).split(' ');
        assert.ok(again.length >= 145 && again.length <= 151, `30 s at most: ${again.length} words`);
        m.c.onConnected('system', 'closed');
        await m.say(241, 260);
        m.c.onTranscript('system', w(81, 260), true);
        await m.say(261, 340);
        assert.equal(m.handed.length, 3);
        assert.equal(heard(m.handed[2]).includes('w200 '), false, 'only what came back without text');
    });

    test('a noise nobody can write down is sent again four times at most, not at every restart', async () => {
        const m = meeting(nobody);
        m.onRestart = () => m.c.onConnected('system', 'planned');
        await m.say(1, 3_000);
        assert.ok(m.restarts.length >= 5, `ten minutes of it: ${m.restarts.length} restarts`);
        const sent = m.handed.filter((p) => p.length).map((p) => heard(p).split(' '));
        assert.equal(sent.length, 4);
        assert.ok(sent.every((s) => s.length > 50));
        assert.equal(new Set(sent.flat()).size, sent.flat().length, 'no word a third time');
    });

    test('and once more only when the other channel\'s text shows that the service works', async () => {
        const m = meeting(nobody);
        m.onRestart = () => m.c.onConnected('system', 'planned');
        for (let n = 1; n <= 3_000; n += 10) { await m.say(n, n + 9); m.c.onTranscript('mic', `line ${n}`, true); }
        assert.ok(m.restarts.length >= 5);
        assert.equal(m.handed.filter((p) => p.length).length, 2);
    });

    test('a service that takes the audio of both channels and answers nothing for two minutes: every new connection gets what was said', async () => {
        const m = meeting(nobody);
        m.onRestart = () => m.c.onConnected('system', 'planned');
        await m.say(1, 650);
        assert.equal(m.restarts.length, 3);
        assert.ok(m.handed.every((p) => heard(p).split(' ').length >= 70), m.handed.map((p) => heard(p).split(' ').length).join());
    });
});

describe('sound without text', () => {
    /** Words `from` to `to` in sentences of 20, with a breath between them. */
    const talk = async (m, from, to) => { for (let n = from; n <= to; n += 20) { await m.say(n, Math.min(to, n + 19)); await m.quiet(700); } };
    /** Ten minutes of it on a provider that opens at once and says nothing; `hears` is what a second hearing finds. */
    async function tenMinutes(hears, saysWhenOpen) {
        let heardMs = 0;
        const m = meeting({ saysWhenOpen, transcribers: () => [{ id: 'x', kind: 'same-provider', async transcribe(clip) { m.tried++; heardMs += clip.endMs - clip.startMs; return hears(clip); } }] });
        if (!saysWhenOpen) m.onRestart = () => m.c.onConnected('system', 'planned');
        await talk(m, 1, 2_600);
        await m.quiet(120_000);
        return Object.assign(m, { heardMs });
    }
    /** What the transcript lacks of 1 to `to`, and what it has twice. */
    function wrong(m, to) {
        const got = m.said().join(' ').split(' ').filter(Boolean);
        return { missing: w(1, to).split(' ').filter((x) => !got.includes(x)).join(' '), twice: got.filter((x, i) => got.indexOf(x) !== i).join(' ') };
    }

    test('noise in the room is heard again until three connections had no word for it, not for an hour', async () => {
        const m = await tenMinutes(() => '');
        assert.ok(m.heardMs < 120_000, `${m.heardMs / 1000} s of ten minutes`);
        assert.deepEqual(m.said(), []);
        const tried = m.tried;
        m.c.onTranscript('system', 'so where were we', true);
        await m.say(3_001, 3_010);
        m.c.onProviderError('system');
        m.c.onTranscript('system', 'and that is all', true);
        await m.quiet(9_000);
        assert.ok(m.tried > tried, 'a real outage after it is looked at as before');
    });

    test('a provider that is really dead for ten minutes: every word is heard, also when it cannot say that it is open', async () => {
        for (const saysWhenOpen of [undefined, { now: false }]) {
            const m = await tenMinutes((clip) => hear(clip.pcm), saysWhenOpen);
            assert.deepEqual(wrong(m, 2_600), { missing: '', twice: '' });
        }
    });

    test('nobody there to hear it a second time while it lasts is not "no word in it"', async () => {
        let up = false;
        const m = meeting({ online: () => up });
        m.onRestart = () => m.c.onConnected('system', 'planned');
        await talk(m, 1, 400);
        up = true;
        await m.quiet(100_000);
        assert.deepEqual(wrong(m, 400), { missing: '', twice: '' });
    });
});

describe('Natively on loudspeakers: its relay takes no microphone while the interviewer speaks', () => {
    const relay = { holdsEchoBack: true, transcribers: () => [] };

    test('three minutes of the interviewer: the microphone is not restarted, and none of it is sent as the user', async () => {
        const m = meeting(relay);
        await m.loudspeakers(1, 900);
        assert.deepEqual([m.restarts.length, m.handed.length], [0, 0]);
        // With any other provider the echo comes as text, and none is a dead connection.
        const own = meeting({ transcribers: () => [] });
        await own.loudspeakers(1, 900);
        assert.ok(own.restarts.length > 0);
    });

    test('the user speaks and nothing comes: restarted, and sent again without what the interviewer said in between', async () => {
        const m = meeting(relay);
        await m.loudspeakers(1, 40);
        await m.quiet(1_000);
        await m.say(101, 112, 'mic');
        await m.loudspeakers(41, 60);
        await m.quiet(1_000);
        await m.say(113, 130, 'mic');
        assert.equal(m.restarts.length, 1);
        assert.equal(hear(Buffer.concat(m.handed[0])), w(101, 120));
    });

    test('the interviewer\'s own channel gives no text either: the relay is dead, and the microphone counts', async () => {
        const m = meeting(relay);
        await m.loudspeakers(1, 200, { text: false });
        assert.ok(m.restarts.length >= 2, 'both channels');
    });

    test('the interviewer has stopped: what comes 0.6 s later is the user', async () => {
        const m = meeting(relay);
        await m.loudspeakers(1, 40);
        await m.quiet(700);
        await m.say(101, 180, 'mic');
        assert.equal(m.restarts.length, 1);
    });
});

test('a connection that has just opened has 5 s to answer before the watchdog stops it', async () => {
    const m = meeting();
    await m.say(1, 5);
    m.c.onTranscript('system', w(1, 5), true);
    m.c.onProviderError('system');
    await m.say(6, 74);                       // 13.8 s
    m.c.onConnected('system', 'closed');      // 1.2 s before it is due
    await m.say(75, 98);
    assert.equal(m.restarts.length, 0);
    m.c.onTranscript('system', w(6, 95), true);
    await m.say(99, 110);
    assert.equal(m.restarts.length, 0, 'it was busy with what had waited');
    // The same, and it does not answer.
    const dead = meeting();
    await dead.say(1, 5);
    dead.c.onTranscript('system', w(1, 5), true);
    dead.c.onProviderError('system');
    await dead.say(6, 74);
    dead.c.onConnected('system', 'closed');
    const opened = dead.now;
    await dead.say(75, 105);
    assert.equal(dead.restarts.length, 1);
    assert.ok(dead.restarts[0] - opened >= D.openGraceMs && dead.restarts[0] - opened < D.openGraceMs + 200);
});

test('the interviewer\'s sentence out of the loudspeakers, on screen as the user\'s when the microphone\'s connection hangs: not a line', async () => {
    for (const [text, kept] of [[w(1, 8), []], ['no I have never done that before', ['no I have never done that before']]]) {
        const m = meeting({ watchdog: false });
        await m.loudspeakers(1, 8, { text: false });
        m.c.onTranscript('system', w(1, 8), true);
        m.c.onTranscript('mic', text, false);
        await m.quiet(9_000, 'mic');
        m.c.onConnected('mic', 'closed', true);
        assert.deepEqual(m.said('mic'), kept);
    }
});

describe('for Auto Answer', () => {
    /** The live line the drop left, what the second hearing makes of its seconds, and the first live line after it. */
    async function recovered(live, clip, next) {
        const m = meeting({ watchdog: false, transcribers: () => [{ id: 'x', kind: 'same-provider', async transcribe() { return clip; } }] });
        await m.say(1, 10);
        m.c.onTranscript('system', live, true);
        m.c.onProviderError('system');
        await m.say(11, 14);
        await m.quiet(1_500);
        m.c.onConnected('system', 'closed');
        if (next) m.c.onTranscript('system', next, true);
        await m.quiet(9_000);
        return m.lines.filter((l) => l.how === 'recovered').map((l) => [l.text, l.mostlyKnown]);
    }

    test('the end of a question the drop cut in two is new, however little it is', async () => {
        assert.deepEqual(await recovered('So tell me, what is your current', 'So tell me, what is your current notice period?'), [['notice period?', false]]);
    });
    test('words before what the live line has are not', async () => {
        assert.deepEqual(await recovered('Thank you for that', 'Fine, so what is your current notice period and when could you start', 'your current notice period and when could you start?'), [['Fine, so what is', true]]);
    });
});

test('OpenAI: the socket answers no more and closes later; the sentence it hands out then does not hide what it swallowed', async () => {
    const m = meeting({ watchdog: false });
    await m.say(1, 5);
    m.c.onTranscript('system', w(1, 5), false);
    await m.say(6, 30);
    m.c.onCutOffText('system', w(1, 5));      // main has it as a line
    m.c.onConnected('system', 'closed', true);
    await m.quiet(9_000);
    assert.deepEqual(m.said(), [w(6, 30)]);
});

test('the old connection says its last sentence while it is being replaced: that proves nothing about the new one', async () => {
    const m = meeting();
    await m.say(1, 5);
    m.c.onTranscript('system', w(1, 5), false);
    m.onRestart = () => m.c.onTranscript('system', w(1, 6), true);
    await m.say(6, 90);
    assert.equal(m.restarts.length, 1);
    assert.ok(m.c.getOutage('system'), 'still open');
    assert.deepEqual(m.said(), [], 'main has that line from the provider itself');
});

test('a connect that got no answer for 10 s: the hole starts at the last text, not 3 s before the error', async () => {
    const m = meeting({ watchdog: false });
    await m.say(1, 5);
    m.c.onTranscript('system', w(1, 5), true);
    await m.quiet(1_600);
    await m.say(6, 55);
    m.c.onProviderError('system');
    await m.quiet(1_000);
    m.c.onTranscript('system', w(90, 92), true);
    await m.quiet(9_000);
    assert.deepEqual(m.said(), [w(6, 55)]);
});

test('main puts a cut-off sentence into the meeting like any other line, and hands Natively the lost seconds', () => {
    const main = fs.readFileSync(path.join(REPO, 'electron/main.ts'), 'utf8');
    assert.match(main, /onCutOff: \(source, line\) => this\._sttKeepCutOff\[source\]\?\.\(line\),/);
    assert.match(main, /onSegment\(\{ confidence: 1, \.\.\.segment, text, isFinal: true \}, sttId, true\);/);
    assert.match(main, /if \(!cutOff\) this\.sttGap\.onTranscript\(gapSource, segment\.text, segment\.isFinal\);/, 'it is no sign of life');
    assert.match(main, /if \(!failover\.active\) this\.sttGap\.onConnected\(gapSource, about\?\.reopen, about\?\.cut\);/, 'what a stand-in shows is not the primary\'s');
    assert.match(main, /if \(!REPLAY_CAPABLE_PROVIDERS\.has\(this\._sttGapProvider\[source\]\.effective\)\) for \(const pcm of unanswered\(\)\) stt\.write\(pcm\);/);
    assert.match(main, /saysWhenOpen: \(source\) => SAYS_WHEN_OPEN\.has\(this\._sttGapProvider\[source\]\.effective\),/);
    assert.match(main, /holdsEchoBack: \(\) => this\._sttGapProvider\.mic\.effective === 'natively',/, 'only our relay does');
    assert.match(main, /if \(segment\.cut\) this\.sttGap\.onCutOffText\(gapSource, segment\.text\);\s+onSegment\(segment, effectiveSttId, !!segment\.cut\);/);
    assert.match(main, /!seg\.mostlyKnown && recoveredLineMayBeAnswered\(seg, Date\.now\(\)\)[\s\S]{0,120}text: seg\.heard,/, 'Auto Answer judges the whole question');
});
