// A speech service that answers nothing for a while, or late (2026-12-25).
//
// Its connections open and it reports no error. The watchdog makes a new connection and what
// was said is listened to again (sttGapRecovery.ts), but that second connection gets no answer
// either, and "no answer" was taken for "no word in it": the outage was over and its words were
// gone. In simulated meetings with Soniox and 45 s of silence 580 of 2,237 words, 25 in 3.3.3;
// with answers 14 s late 79 of 1,370.
//
// Now an empty answer ends an outage only when something shows that the service works, a second
// listen waits for a slow one, and what stays unanswered is asked for when text comes again.
//
// The built module with the real second listen, on a pretended service and a pretended clock.
// A "word" is 200 ms of its own loudness. Shared code, the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { repoRoot } from '../../utils/__tests__/_sourceSlices.mjs';

const { SttGapRecoveryCoordinator, createReplayTranscriber } = createRequire(import.meta.url)(`${repoRoot}/dist-electron/electron/audio/sttGapRecovery.js`);

const RATE = 16_000;
const LAG_MS = 200;
const sound = (ms, level) => { const b = Buffer.alloc((RATE * ms) / 1000 * 2); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(level, i); return b; };
const loudness = (n) => 1000 + n * 10;

/** A meeting of two channels over a service that can be `deaf` or late. */
function meeting({ listensAgain = true } = {}) {
    let now = 1_000_000;
    let timers = [];
    const service = { deaf: false, lagMs: 0, heardAgainMs: 0, dies: 0 };
    const at = (ms, fn) => { const t = { at: now + ms, fn }; timers.push(t); return t; };
    /** Writes down the words it is given; a sentence is over after 500 ms of quiet. */
    class Connection extends EventEmitter {
        words = []; run = 0; level = 0; quietMs = 0;
        setSampleRate() {}
        start() { at(100, () => this.emit('connected')); }
        stop() { this.gone = true; }
        answer(isFinal) {
            const text = this.words.join(' ');
            if (isFinal) this.words = [];
            if (!text || service.deaf || this.dead) return;
            // In order, also when it stops being late.
            this.saidMs = Math.max(this.saidMs ?? 0, now + LAG_MS + service.lagMs);
            at(this.saidMs - now, () => { if (!this.gone) this.emit('transcript', { text, isFinal }); });
        }
        write(pcm) {
            for (let i = 0; i + 1 < pcm.length; i += 2) {
                const v = pcm.readInt16LE(i);
                if (v !== this.level) { this.level = v; this.run = 0; }
                this.quietMs = v >= 1000 ? 0 : this.quietMs + 1000 / RATE;
                if (++this.run === RATE / 10 && v >= 1000) { this.words.push(`w${(v - 1000) / 10}`); this.answer(false); }
                if (this.quietMs > 500 && this.words.length) this.answer(true);
            }
        }
    }
    const live = {};
    const out = { lines: [], restarts: 0 };
    const connect = (source) => {
        live[source] = new Connection();
        live[source].on('connected', () => c.onConnected(source));
        live[source].on('transcript', ({ text, isFinal }) => {
            c.onTranscript(source, text, isFinal);
            if (isFinal) out.lines.push({ source, text, at: now });
        });
        live[source].start();
    };
    const c = new SttGapRecoveryCoordinator({
        transcribers: () => !listensAgain ? [] : [createReplayTranscriber('x', 'same-provider', () => {
            const again = new Connection();
            again.dead = service.dies-- > 0;
            const write = again.write.bind(again);
            again.write = (pcm) => { service.heardAgainMs += pcm.length / 2 / RATE * 1000; write(pcm); };
            return again;
        }, { saysWhenOpen: true, now: () => now, sleep: (ms) => new Promise((r) => at(ms, r)) })],
        onRecovered: (seg) => out.lines.push({ source: seg.source, text: seg.text, at: now, recovered: true }),
        onCutOff: (source, line) => out.lines.push({ source, text: line.text, at: now }),
        restartStt: (source) => { out.restarts++; live[source].stop(); connect(source); },
        watchdogEnabled: () => true,
        saysWhenOpen: () => true,
        now: () => now,
        schedule: (fn, ms) => at(ms, fn),
        cancel: (t) => { timers = timers.filter((x) => x !== t); },
        log() {},
    });
    c.startMeeting();
    connect('system'); connect('mic');
    const pass = async (ms, levelOf) => {
        for (let t = 0; t < ms; t += 100) {
            now += 100;
            const due = timers.filter((x) => x.at <= now);
            timers = timers.filter((x) => x.at > now);
            for (const x of due.sort((a, b) => a.at - b.at)) x.fn();
            for (const source of ['system', 'mic']) { const pcm = Buffer.concat([levelOf?.(source, t) ?? 0].flat().map((level, _i, all) => sound(100 / all.length, level))); live[source].write(pcm); c.onAudio(source, pcm, RATE); }
            for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
        }
    };
    let next = 1;
    const said = { system: [], mic: [] };
    return {
        c, service, out, live, pass, now: () => now,
        /** `turns` sentences, the two channels in turn. */
        async talk(turns, sources = ['system', 'mic'], words = 11, breathMs = 800) {
            for (let i = 0; i < turns; i++) {
                const source = sources[i % sources.length];
                for (let n = 0; n < words; n++, next++) { const level = loudness(next); said[source].push(`w${next}`); await pass(200, (s) => (s === source ? level : 0)); }
                await pass(breathMs);
            }
        },
        /** The words of a channel that are not in the transcript, and those that are more than once. */
        wrong(source) {
            const words = out.lines.filter((l) => l.source === source).flatMap((l) => l.text.split(' '));
            return { missing: said[source].filter((x) => !words.includes(x)).length, twice: words.length - new Set(words).size };
        },
    };
}
const RIGHT = { missing: 0, twice: 0 };

describe('a service that answers nothing', () => {
    for (const seconds of [45, 90]) for (const dead of [false, true]) {
        test(`for ${seconds} s${dead ? ', and its connections never answer again' : ''}: every word comes once it does`, async () => {
            const m = meeting();
            await m.talk(6);
            m.service.deaf = true;
            if (dead) for (const x of ['system', 'mic']) m.live[x].dead = true;
            await m.talk(Math.round(seconds / 3));
            m.service.deaf = false;
            await m.talk(10);
            // A clip takes about 7 s, one after the other, the interviewer's first.
            await m.pass(300_000);
            assert.deepEqual({ system: m.wrong('system'), mic: m.wrong('mic') }, { system: RIGHT, mic: RIGHT });
        });
    }

    test('the question everybody waits for comes without anybody speaking again', async () => {
        const m = meeting();
        await m.talk(6);
        m.service.deaf = true;
        await m.pass(8_000);
        await m.talk(3, ['system']);
        const asked = m.now();
        await m.pass(30_000);
        m.service.deaf = false;
        await m.pass(60_000);
        assert.deepEqual(m.wrong('system'), RIGHT);
        assert.ok(m.out.lines.at(-1).recovered && m.out.lines.at(-1).at - asked < 75_000, `${(m.out.lines.at(-1).at - asked) / 1000} s`);
    });

    test('one that comes back while a clip is being listened to: its beginning is not lost', async () => {
        const m = meeting();
        await m.talk(6);
        m.service.deaf = true;
        await m.pass(8_000);
        await m.talk(5, ['system']);
        // The stall, 8 s, and into the second listen.
        while (!m.service.heardAgainMs) await m.pass(100);
        await m.pass(3_000);
        m.service.deaf = false;
        await m.pass(90_000);
        assert.deepEqual(m.wrong('system'), RIGHT);
    });
});

/** A made-up meeting around `seconds` of silence of the service: who talks, how long and with what pauses comes of `seed`. */
async function anyMeeting(seed, seconds, { deadBefore = false, deadAfter = false, who }) {
    let r = seed;
    const upTo = (n) => (r = (r * 16_807) % 2_147_483_647) % n;
    const m = meeting();
    const talkFor = async (ms) => { const from = m.now(); while (m.now() - from < ms) await m.talk(1, [who[upTo(who.length)]], 3 + upTo(22), 300 + 100 * upTo(14)); };
    const dead = () => { for (const x of ['system', 'mic']) m.live[x].dead = true; };
    await talkFor(20_000 + upTo(15_000));
    m.service.deaf = true;
    if (deadBefore) dead();
    await talkFor(seconds * 1000);
    if (deadAfter) dead();
    m.service.deaf = false;
    await talkFor(60_000);
    await m.pass(400_000);
    const [a, b] = [m.wrong('system'), m.wrong('mic')];
    return { missing: a.missing + b.missing, twice: a.twice + b.twice };
}

test('the silence of a service ends in the middle of a sentence: nothing is gone, nothing is there again and again (2026-12-26)', async () => {
    // Asked for again and again, the same two minutes were written down up to three times: 304 words in one meeting.
    const wrong = { missing: 0, twice: 0 };
    for (const who of [['system'], ['system', 'mic']]) for (const seconds of [29, 31, 40, 43, 100]) for (const deadAfter of [false, true]) {
        const w = await anyMeeting(1 + seconds * 7919 + who.length, seconds, { who, deadAfter, deadBefore: seconds === 100 });
        wrong.missing += w.missing; wrong.twice += w.twice;
    }
    assert.ok(wrong.missing <= 10 && wrong.twice <= 10, JSON.stringify(wrong));
});

test('music on hold, then the connection dies and the other side comes: they are heard within a minute (2026-12-26)', async () => {
    const m = meeting();
    const music = (source) => (source === 'system' ? [4_000, 4_400] : 0);
    await m.pass(5 * 60_000, music);
    m.live.system.dead = true;
    await m.pass(60_000, music);
    const came = m.now();
    await m.talk(60);
    await m.pass(60_000);
    const first = m.out.lines.find((l) => l.source === 'system');
    assert.ok(first && first.at - came < 60_000, `${(first?.at - came) / 1000} s`);
    assert.deepEqual(m.wrong('system'), RIGHT);
});

test('the same with a service that listens to nothing twice, as Natively\'s own: in three minutes at most, not eleven (2026-12-26)', async () => {
    for (const minutes of [7, 8, 9]) {
        const m = meeting({ listensAgain: false });
        // Louder than any voice after it: only the time tells that it is over.
        const music = (source) => (source === 'system' ? [27_000, 29_000] : 0);
        await m.pass(minutes * 60_000, music);
        m.live.system.dead = true;
        await m.pass(5_000, music);
        const came = m.now();
        await m.talk(70, ['system']);
        const first = m.out.lines.find((l) => l.source === 'system');
        assert.ok(first && first.at - came < 180_000, `${minutes} min of music: ${(first?.at - came) / 1000} s`);
    }
});

test('for Auto Answer: text that waited more than a minute for the connection is late, any other is not (2026-12-26)', async () => {
    const m = meeting();
    await m.talk(4);
    assert.equal(m.c.isLateText('system'), false);
    await m.pass(150_000);
    assert.equal(m.c.isLateText('system'), false, 'a long pause alone, with a connection that works');
    m.c.onProviderError('system');
    await m.pass(3_000, (s) => (s === 'system' ? loudness(500) : 0));
    await m.pass(50_000);
    m.c.onConnected('system', 'closed');
    assert.equal(m.c.isLateText('system'), false, 'under a minute');
    await m.pass(20_000);
    assert.equal(m.c.isLateText('system'), true);
    assert.equal(m.c.isLateText('mic'), false);
    await m.pass(500, (s) => (s === 'system' ? loudness(501) : 0));
    assert.equal(m.c.isLateText('system'), false, 'somebody speaks');
});

for (const seconds of [8, 11, 14]) {
    test(`a service that answers ${seconds} s late for half a minute: nothing is missing, and nothing stands there twice`, async () => {
        const m = meeting();
        await m.talk(6);
        await m.pass(9_000);
        m.service.lagMs = seconds * 1000;
        await m.talk(9);
        await m.pass(seconds * 1000);
        m.service.lagMs = 0;
        await m.talk(8);
        await m.pass(90_000);
        assert.ok(m.out.restarts > 0, 'precondition: it looked like a dead connection');
        assert.deepEqual({ system: m.wrong('system'), mic: m.wrong('mic') }, { system: RIGHT, mic: RIGHT });
    });
}

test('a late service and short sentences: the lines that come live are not there a second time', async () => {
    const m = meeting();
    await m.talk(6);
    m.service.lagMs = 14_000;
    await m.talk(24, ['system'], 4, 600);
    await m.pass(14_000);
    m.service.lagMs = 0;
    await m.pass(90_000);
    assert.ok(m.out.lines.some((l) => l.recovered), 'precondition: some of it was heard again');
    assert.deepEqual(m.wrong('system'), RIGHT);
});

test('the second connection dies silently like the first: what was said is asked for once more', async () => {
    const m = meeting();
    await m.talk(6);
    m.service.deaf = true;
    await m.talk(6);
    m.service.deaf = false;
    m.service.dies = 1;
    await m.talk(8);
    await m.pass(90_000);
    assert.deepEqual({ system: m.wrong('system'), mic: m.wrong('mic') }, { system: RIGHT, mic: RIGHT });
});

test('twenty minutes of a loud fan: few new connections, and little of it is listened to again', async () => {
    for (const talks of [false, true]) {
        const m = meeting();
        for (let minute = 0; minute < 20; minute++) {
            if (talks) for (let i = 0; i < 6; i++) { m.c.onTranscript('system', 'and so on', true); await m.pass(2_000, (s) => (s === 'mic' ? 300 : 0)); }
            await m.pass(talks ? 48_000 : 60_000, (s) => (s === 'mic' ? 300 : 0));
        }
        assert.ok(m.out.restarts <= 7, `${m.out.restarts} connections`);
        assert.ok(m.service.heardAgainMs < 120_000, `${m.service.heardAgainMs / 1000} s`);
    }
});

test('a dictation of nothing is still over after 3 s: only the recovery is patient', async () => {
    for (const [patient, waits] of [[undefined, [2_800, 4_000]], [() => false, [2_800, 4_000]], [() => true, [14_800, 16_000]]]) {
        let now = 0;
        const stt = Object.assign(new EventEmitter(), { setSampleRate() {}, start() { this.emit('connected'); }, write() {}, stop() {} });
        const t = createReplayTranscriber('x', 'same-provider', () => stt, { saysWhenOpen: true, now: () => now, sleep: async (ms) => { now += ms; } });
        const text = await t.transcribe({ pcm: sound(1_000, 1_500), sampleRate: RATE, startMs: 0, endMs: 1_000, speechMs: 1_000 }, patient);
        const waited = now - 500 - 600;
        assert.equal(text, '');
        assert.ok(waited >= waits[0] && waited <= waits[1], `${waited} ms`);
    }
});
