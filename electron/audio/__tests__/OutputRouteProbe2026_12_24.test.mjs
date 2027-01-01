// macOS: a system-audio tap hears one output device (issue #870 fix), so a call
// playing on another one is not transcribed. The probe gives the shared detector
// (outputRouteMismatch.mjs) the evidence for its "Meeting Audio on Another
// Device" warning. Both platform branches run here, with the platform passed in.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { OutputRouteMismatchDetector, QUIET_AFTER_SIGNAL_MS } from '../outputRouteMismatch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { captureQuietSinceMs, createOutputRouteProbe, otherMeetingOutputs } = require(path.join(root, 'dist-electron/electron/audio/outputRouteProbe.js'));

const SELF = { pid: 500, execPath: '/Applications/Natively.app/Contents/MacOS/Natively' };
const SPEAKERS = 'BuiltInSpeakerDevice';
const HEADSET = 'usb-headset';
const WAVE_MIC = 'wave-link-microphone-fx';

const ZOOM = { pid: 700, bundleId: 'us.zoom.xos', path: '/Applications/zoom.us.app/Contents/MacOS/zoom.us', usesMic: true };
const CHROME = { pid: 910, bundleId: 'com.google.Chrome.helper', path: '/Applications/Google Chrome.app/Contents/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper', usesMic: true };
const WAVE_LINK = { pid: 800, bundleId: 'com.elgato.WaveLink', path: '/Applications/WaveLink.app/Contents/MacOS/WaveLink', usesMic: true, deviceIds: [WAVE_MIC] };
const NATIVELY = { pid: 500, bundleId: 'com.natively.app', path: SELF.execPath, usesMic: true, deviceIds: [HEADSET] };

/** A meeting polled once a second, as main.ts does. `levels`: device -> level at a given second. */
async function meeting({ seconds, apps, levels = {}, boundId = SPEAKERS, defaultId = SPEAKERS, explicit = false, heardSignal = false, quietFromMs = 0, startMs = 1000 }) {
    const meters = [];
    let now = startMs;
    class AppOutputMeter {
        constructor(pids, id) { Object.assign(this, { pids, id, open: true, openedAt: now }); meters.push(this); }
        takePeak() {
            assert.ok(this.open, 'a stopped meter is not read');
            const level = levels[this.id];
            return typeof level === 'function' ? level(now) : level ?? 0;
        }
        getError() { return null; }
        stop() { this.open = false; }
    }
    const native = { getPlayingApps: async () => (typeof apps === 'function' ? apps(now) : apps), AppOutputMeter, getDefaultOutputDeviceId: () => defaultId };
    const probe = createOutputRouteProbe('darwin', native, SELF);
    const detector = new OutputRouteMismatchDetector();
    const decisions = [];
    for (let i = 0; i < seconds; i++, now += 1000) {
        const evidence = await probe.read({ nowMs: now, quietMs: now - quietFromMs, heardSignal, explicit, requestedId: explicit ? boundId : null, boundId, warned: detector.warned });
        if (!evidence) continue;
        const d = detector.observe({ nowMs: now, quietSinceMs: quietFromMs || 1, heardSignal, explicit, ...evidence });
        if (d.type !== 'none') decisions.push([d.type, d.deviceId]);
    }
    return { decisions, meters, probe };
}

test('macOS: Zoom heard on a headset while the capture is on the speakers: one warning, never a switch', async () => {
    const { decisions, meters } = await meeting({ seconds: 60, apps: [{ ...ZOOM, deviceIds: [HEADSET] }], levels: { [HEADSET]: 0.3 } });
    assert.deepEqual(decisions, [['warn', HEADSET]]);
    assert.deepEqual(meters.map((m) => [m.id, m.pids, m.open]), [[HEADSET, [700], false]], 'only the meeting app, one meter, closed once the user was told');
});

test('macOS #870: Wave Link playing the user into its virtual microphone is never measured or suggested', async () => {
    const { decisions, meters } = await meeting({ seconds: 60, apps: [WAVE_LINK, { ...ZOOM, deviceIds: [SPEAKERS] }], levels: { [WAVE_MIC]: 0.5 } });
    assert.deepEqual([decisions, meters], [[], []]);
});

test('macOS: a headset used only as the microphone is listed as an output, reads silent, and does not warn', async () => {
    const { decisions, meters } = await meeting({ seconds: 60, apps: [{ ...ZOOM, deviceIds: [HEADSET, SPEAKERS] }], levels: { [HEADSET]: 0 } });
    assert.deepEqual(decisions, []);
    assert.deepEqual(meters.map((m) => m.id), [HEADSET], 'not the captured device');
});

test('macOS: a call that starts later is still found', async () => {
    const { decisions } = await meeting({ seconds: 60, apps: [{ ...ZOOM, deviceIds: [HEADSET] }], levels: { [HEADSET]: (now) => (now > 30_000 ? 0.2 : 0) } });
    assert.deepEqual(decisions, [['warn', HEADSET]]);
});

test('macOS: a short chime on the other device does not warn', async () => {
    const { decisions } = await meeting({ seconds: 60, apps: [{ ...ZOOM, deviceIds: [HEADSET] }], levels: { [HEADSET]: (now) => (now >= 6_000 && now < 8_000 ? 0.4 : 0) } });
    assert.deepEqual(decisions, []);
});

test('macOS: a capture that hears every device has nothing to warn about', async () => {
    const { decisions, meters } = await meeting({ seconds: 60, boundId: '', apps: [{ ...ZOOM, deviceIds: [HEADSET] }], levels: { [HEADSET]: 0.3 } });
    assert.deepEqual([decisions, meters], [[], []]);
});

test('macOS: while the default output has moved and the capture has not followed yet, it waits', async () => {
    const moved = { seconds: 20, defaultId: HEADSET, apps: [{ ...ZOOM, deviceIds: [HEADSET] }], levels: { [HEADSET]: 0.3 } };
    assert.deepEqual((await meeting(moved)).decisions, []);
    // A device picked in Settings is not followed, so there it does warn.
    assert.deepEqual((await meeting({ ...moved, explicit: true })).decisions, [['warn', HEADSET]]);
});

test('macOS: once the capture has carried the call, only a long silence counts, and nothing is measured before it', async () => {
    const base = { apps: [{ ...ZOOM, deviceIds: [HEADSET] }], levels: { [HEADSET]: 0.3 }, heardSignal: true };
    const early = await meeting({ ...base, seconds: QUIET_AFTER_SIGNAL_MS / 1000 - 7 });
    assert.deepEqual([early.decisions, early.meters], [[], []]);
    assert.deepEqual((await meeting({ ...base, seconds: 40 })).decisions, [['warn', HEADSET]]);
});

test('macOS: one meter is held through a whole call, never opened per reading (a short-lived tap can freeze the Mac on Bluetooth)', async () => {
    const { meters, probe } = await meeting({ seconds: 300, apps: [{ ...ZOOM, deviceIds: [HEADSET] }] });
    assert.deepEqual(meters.map((m) => m.open), [true]);
    probe.release();
    assert.deepEqual(meters.map((m) => m.open), [false], 'released when the call is heard or the meeting ends');
});

test('macOS: a new process of the call app gets a new meter, and the old one is closed', async () => {
    const { meters } = await meeting({ seconds: 20, apps: (now) => [{ ...ZOOM, pid: now < 10_000 ? 700 : 701, deviceIds: [HEADSET] }] });
    assert.deepEqual(meters.map((m) => [m.pids[0], m.open]), [[700, false], [701, true]]);
});

test('macOS: released while the apps are being listed, it opens nothing', async () => {
    let list;
    let opened = 0;
    const probe = createOutputRouteProbe('darwin', {
        getPlayingApps: () => new Promise((r) => { list = r; }),
        AppOutputMeter: class { constructor() { opened++; } },
        getDefaultOutputDeviceId: () => SPEAKERS,
    }, SELF);
    const reading = probe.read({ nowMs: 10_000, quietMs: 10_000, heardSignal: false, explicit: false, requestedId: null, boundId: SPEAKERS, warned: new Set() });
    probe.release();
    list([{ ...ZOOM, deviceIds: [HEADSET] }]);
    assert.equal(await reading, null);
    assert.equal(opened, 0);
});

test('macOS: a meter that fails is no evidence, is logged once and is not reopened', async () => {
    let opened = 0;
    const warn = console.warn;
    const logged = [];
    console.warn = (...a) => logged.push(a);
    try {
        const probe = createOutputRouteProbe('darwin', {
            getPlayingApps: async () => [{ ...ZOOM, deviceIds: [HEADSET] }],
            AppOutputMeter: class { constructor() { opened++; } takePeak() { return 0; } getError() { return 'no tap'; } stop() {} },
            getDefaultOutputDeviceId: () => SPEAKERS,
        }, SELF);
        for (const nowMs of [10_000, 20_000]) {
            const e = await probe.read({ nowMs, quietMs: 10_000, heardSignal: false, explicit: false, requestedId: null, boundId: SPEAKERS, warned: new Set() });
            assert.deepEqual(e.peaks, [{ id: HEADSET, peak: 0 }]);
        }
    } finally {
        console.warn = warn;
    }
    assert.deepEqual([opened, logged.length], [1, 1]);
});

test('macOS: which apps count: call apps always, browsers and chat apps only in a call, never Natively', () => {
    const ids = (apps) => [...otherMeetingOutputs(apps, SPEAKERS, SELF)];
    assert.deepEqual(ids([{ ...ZOOM, usesMic: false, deviceIds: [HEADSET] }]), [[HEADSET, [700]]], 'a webinar needs no microphone');
    assert.deepEqual(ids([{ ...CHROME, usesMic: false, deviceIds: [HEADSET] }]), [], 'music in a browser is not a call');
    assert.deepEqual(ids([{ ...CHROME, usesMic: false, deviceIds: [HEADSET] }, { ...CHROME, pid: 911, deviceIds: [] }]), [[HEADSET, [910]]], 'its other process holds the microphone');
    assert.deepEqual(ids([NATIVELY, WAVE_LINK]), []);
});

test('Windows: the endpoint peaks go through unchanged, with the captured endpoint filled in', async () => {
    const seen = { peaks: [{ id: 'headset', peak: 0.4 }], defaultId: 'speakers', commsId: 'headset' };
    const probe = createOutputRouteProbe('win32', { probeOutputRoutes: async () => seen }, SELF);
    const at = { nowMs: 1, quietMs: 0, heardSignal: false, explicit: false, requestedId: null, boundId: '', warned: new Set() };
    assert.deepEqual(await probe.read(at), { ...seen, capturedId: 'speakers' });
    assert.deepEqual(await probe.read({ ...at, requestedId: 'dac' }), { ...seen, capturedId: 'dac' });
});

test('no probe on another system or with a native binary that predates it', () => {
    const mac = { getPlayingApps: async () => [], AppOutputMeter: class {} };
    const win = { probeOutputRoutes: async () => ({ peaks: [], defaultId: '', commsId: '' }) };
    assert.equal(createOutputRouteProbe('linux', { ...mac, ...win }, SELF), null);
    assert.equal(createOutputRouteProbe('darwin', win, SELF), null);
    assert.equal(createOutputRouteProbe('win32', mac, SELF), null);
    assert.equal(createOutputRouteProbe('darwin', null, SELF), null);
});

test('a macOS tap that has delivered nothing is quiet since its start; without a bound device, unknown', () => {
    // Nothing plays on the captured speakers: the tap never delivers a chunk.
    assert.equal(captureQuietSinceMs(0, 5_000, SPEAKERS), 5_000);
    assert.equal(captureQuietSinceMs(9_000, 5_000, SPEAKERS), 9_000, 'chunks say more once they arrive');
    // Windows, ScreenCaptureKit, or still starting: as before, no chunk is no evidence.
    assert.equal(captureQuietSinceMs(0, 5_000, ''), 0);
});

test('main.ts runs the watcher through the probe on both systems and hands it the bound device', () => {
    const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const start = main.slice(main.indexOf('private startOutputRouteMismatchWatcher(): void {'), main.indexOf('private stopOutputRouteMismatchWatcher(): void {'));
    assert.match(start, /createOutputRouteProbe\(process\.platform, NativeModule, /);
    assert.doesNotMatch(start, /'win32'/);
    assert.match(main, /boundId: capture\.getBoundOutputId\(\)/);
    const check = main.slice(main.indexOf('private async checkOutputRouteMismatch('), main.indexOf('private _defaultInputWatcherInterval'));
    assert.match(check, /captureQuietSinceMs\(this\._systemAudioQuietSinceMs, this\._systemAudioStartedAtMs, capture\.getBoundOutputId\(\)\)/);
    assert.match(main, /_outputRouteMismatchInterval = null;\s*\}\s*this\._outputRouteProbe\?\.release\(\);/, 'the end of a meeting closes the meters');
    assert.match(check, /nowMs - quietSince < 1000\) \{\s*probeRoutes\.release\(\);/, 'and so does hearing the call');
    assert.match(main, /const armStuckWatchdog = \(\) => \{[\s\S]{0,900}?this\._systemAudioStartedAtMs = Date\.now\(\);/);
});
