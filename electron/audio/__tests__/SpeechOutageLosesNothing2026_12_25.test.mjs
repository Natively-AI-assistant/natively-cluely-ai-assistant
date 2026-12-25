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
const loudness = (n) => 1000 + n * 50;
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
        if (++run === RATE / 10 && v >= 1000) words.push(`w${(v - 1000) / 50}`);
    }
    return words.join(' ');
}
const w = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `w${from + i}`).join(' ');

function meeting({ online = () => true, transcribers, saysWhenOpen, watchdog = true, options } = {}) {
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

    test('a noise nobody can write down is sent again once, not at every restart', async () => {
        const m = meeting(nobody);
        m.onRestart = () => m.c.onConnected('system', 'planned');
        await m.say(1, 600);
        assert.equal(m.handed.length, 2, 'two minutes of it');
        const sent = m.handed.map((p) => heard(p).split(' '));
        assert.ok(sent.every((s) => s.length > 50));
        assert.equal(new Set(sent.flat()).size, sent.flat().length, 'no word a third time');
    });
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
    assert.match(main, /!seg\.mostlyKnown && recoveredLineMayBeAnswered\(seg, Date\.now\(\)\)[\s\S]{0,120}text: seg\.heard,/, 'Auto Answer judges the whole question');
});
