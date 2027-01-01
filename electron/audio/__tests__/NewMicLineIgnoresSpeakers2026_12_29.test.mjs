// The microphone's connection was replaced in the middle of the interviewer's sentence, and their
// words out of the loudspeakers became the user's: 36 of 82 on a Windows laptop with the real
// service. A new connection of our relay takes everything for 2.5 s before it holds their voice back.
//
// The built module with a fake clock; the relay is a stand-in with the same 2.5 s (lib/vadGate.js).
// Platform: shared TypeScript above the capture, no platform branch; one run covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/NewMicLineIgnoresSpeakers2026_12_29.test.mjs
import './_noNetwork.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const gap = createRequire(import.meta.url)(path.join(REPO, 'dist-electron/electron/audio/sttGapRecovery.js'));
const RATE = 16_000, THEIRS = 1_500, MINE = 2_500, ROOM = 20;
const sound = (level) => { const b = Buffer.alloc(640); for (let i = 0; i < 640; i += 2) b.writeInt16LE(level, i); return b; };

/** `took`: how many ms of each voice the new connection took in during its first 2.5 s. */
function meeting({ holdsEchoBack = true } = {}) {
    let now = 1_000_000, opensAt = now + 500, openedAt = null;
    const m = { took: { theirs: 0, mine: 0 }, restarts: 0, silenced: 0 };
    const c = m.c = new gap.SttGapRecoveryCoordinator({
        transcribers: () => [], onRecovered() {}, watchdogEnabled: () => true, holdsEchoBack: () => holdsEchoBack, micLineOpen: () => openedAt !== null,
        restartStt: () => { m.restarts++; openedAt = null; opensAt = now + 500; },
        now: () => now, schedule: () => 0, cancel() {}, log() {},
    });
    c.startMeeting();
    let waiting = [];
    /** `ms` of both channels; text comes of the interviewer's every second. */
    m.run = (ms, { system = 0, mic = ROOM }) => {
        for (let k = 0; k < ms / 20; k++) {
            now += 20;
            if (openedAt === null && now >= opensAt) { openedAt = now; c.onConnected('mic', 'planned'); }
            c.onAudio('system', sound(system), RATE);
            if (system && k % 50 === 49) c.onTranscript('system', 'some of their words', false);
            const raw = sound(mic), given = c.forMicConnection(raw);
            waiting.push(given);
            if (given !== raw) m.silenced += 20;
            const before = m.restarts;
            c.onAudio('mic', raw, RATE);               // after the connection has it, as in main.ts
            if (m.restarts > before) waiting = [];      // it went to the old one
            if (openedAt === null) continue;
            if (now - openedAt < 2_500) for (const p of waiting) { const v = p.readInt16LE(0); if (v === THEIRS) m.took.theirs += 20; if (v === MINE) m.took.mine += 20; }
            waiting = [];
        }
    };
    m.lose = (error = true) => { openedAt = null; opensAt = now + (error ? 500 : 1_800); if (error) c.onProviderError('mic'); };
    return m;
}

test('a reconnect in the middle of their sentence takes none of it in as the user\'s', () => {
    const m = meeting();
    m.run(5_000, { mic: 900 });                         // somebody types; no text comes of it
    m.run(30_000, { system: 8_000, mic: THEIRS });
    assert.ok(m.restarts >= 1, 'the line is still checked');
    assert.equal(m.took.theirs, 0);
});

test('the same after a lost connection', () => {
    const m = meeting();
    m.run(10_000, { system: 8_000, mic: THEIRS });
    m.took.theirs = 0;
    m.lose();
    m.run(5_000, { system: 8_000, mic: THEIRS });
    assert.equal(m.took.theirs, 0);
});

test('until it is known whether the user wears a headset, nothing is silenced: an answer over their first words is kept', () => {
    const m = meeting();
    m.run(1_500, { system: 8_000, mic: ROOM });
    m.run(1_000, { system: 8_000, mic: MINE });
    assert.equal(m.silenced, 0);
    assert.equal(m.took.mine, 1_000);
});

test('the user\'s own words reach the new connection whole, from 0.3 s after the other side stopped', () => {
    const m = meeting();
    m.run(10_000, { system: 8_000, mic: THEIRS });
    m.lose();
    m.run(300, {});
    m.run(1_500, { mic: MINE });
    assert.equal(m.took.mine, 1_500);
});

test('with a headset nothing is silenced, also while both talk', () => {
    const m = meeting();
    m.run(10_000, { system: 8_000, mic: ROOM });
    m.lose();
    m.silenced = 0;
    m.run(2_000, { system: 8_000, mic: MINE });
    assert.equal(m.silenced, 0);
});

test('a connection that is no longer new, and another service, get every sound as it is', () => {
    const m = meeting();
    m.run(10_000, { system: 8_000, mic: THEIRS });
    m.silenced = 0;
    m.run(1_000, { system: 8_000, mic: THEIRS });
    assert.equal(m.silenced, 0);
    const other = meeting({ holdsEchoBack: false });
    other.run(5_000, { system: 8_000, mic: THEIRS });
    assert.equal(other.silenced, 0);
});

test('the server ends the connection without an error: nobody says so, and the client keeps 1.8 s for the next', () => {
    const m = meeting();
    m.run(10_000, { system: 8_000, mic: THEIRS });
    m.took.theirs = 0;
    m.lose(false);
    m.run(5_000, { system: 8_000, mic: THEIRS });
    assert.equal(m.took.theirs, 0);
});

test('an error the connection survived changes nothing', () => {
    const m = meeting();
    m.run(10_000, { system: 8_000, mic: THEIRS });
    m.c.onProviderError('mic');
    m.silenced = 0;
    m.run(1_000, { system: 8_000, mic: THEIRS });
    assert.equal(m.silenced, 0);
});

test('the microphone\'s path asks for it, and gap recovery keeps the sound itself', () => {
    const main = fs.readFileSync(path.join(REPO, 'electron/main.ts'), 'utf8');
    assert.match(main, /googleSTT_User\?\.write\(this\.sttGap\.forMicConnection\(heard\)\);/);
    assert.match(main, /micLineOpen: \(\) => \(this\.googleSTT_User as [^)]*\) => boolean \} \| null\)\?\.isLineOpen\?\.\(\) \?\? true,/);
    assert.match(main, /this\.sttGap\.onAudio\('mic', heard, gapRate, heard !== chunk\);/);
});
