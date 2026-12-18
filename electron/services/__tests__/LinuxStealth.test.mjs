// Linux Undetectable layers: parsers on REAL GNOME 50 output (recorded during a
// Google Meet share on Ubuntu 26.04), controller logic on fake detectors and
// fake window ops. macOS/Windows get no backends at all (asserted below).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const d = (p) => require(path.resolve(here, '../../../dist-electron/electron/services/linuxStealth', p));
const { MutterScreenCastParser, isGnomeDesktop } = d('gnomeShareDetector.js');
const { PipeWireScreenCastParser } = d('pipewireShareDetector.js');
const { excludeScript, includeScript, parseCapJournal } = d('kwinCaptureHiding.js');
const { LinuxStealthController } = d('controller.js');
const { selectLinuxStealthBackends, createLinuxStealthController } = d('index.js');
const { parseLogicalMonitorOrigin } = d('mutterDisplays.js');

const fixture = fs.readFileSync(path.resolve(here, 'fixtures/gnome50-mutter-screencast.dbus-monitor.txt'), 'utf8');

test('GNOME: a full-screen then a single-window share, recorded on GNOME 50', () => {
    const events = [];
    const p = new MutterScreenCastParser((e) => events.push(e));
    for (const line of fixture.split('\n')) p.line(line);
    assert.deepEqual(events.map((e) => [e.type, e.kind, e.connector]), [
        ['start', 'monitor', 'eDP-1'],
        ['end', undefined, undefined],
        ['start', 'window', undefined],
        ['end', undefined, undefined],
    ]);
    assert.equal(events[0].session, events[1].session);
    assert.notEqual(events[0].session, events[2].session);
    // Stop AND Closed both arrive for one session: reported once.
    assert.equal(events.filter((e) => e.type === 'end').length, 2);
    // Timestamps come from the desktop's own clock, in ms.
    assert.ok(events[0].at > 1.7e12);
});

test('GNOME: a RecordMonitor whose connector line never came still counts as a monitor share', () => {
    const events = [];
    const p = new MutterScreenCastParser((e) => events.push(e));
    p.line('method call time=1.0 sender=:1 -> destination=:2 serial=1 path=/org/gnome/Mutter/ScreenCast/Session/u9; interface=org.gnome.Mutter.ScreenCast.Session; member=RecordMonitor');
    p.line('method call time=1.1 sender=:1 -> destination=:2 serial=2 path=/org/gnome/Mutter/ScreenCast/Session/u9; interface=org.gnome.Mutter.ScreenCast.Session; member=Start');
    assert.deepEqual(events.map((e) => [e.type, e.kind, e.connector]), [['start', 'monitor', undefined]]);
});

test('GNOME desktop detection', () => {
    assert.equal(isGnomeDesktop({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), true);
    assert.equal(isGnomeDesktop({ XDG_CURRENT_DESKTOP: 'KDE' }), false);
    assert.equal(isGnomeDesktop({}), false);
});

test('PipeWire: a compositor video stream is a share; cameras and consumers are not', () => {
    const events = [];
    const p = new PipeWireScreenCastParser((e) => events.push(e), () => 5);
    const dump = (objs) => { for (const l of JSON.stringify(objs, null, 2).split('\n')) p.line(l); };
    dump([
        { id: 80, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Video/Source', 'node.name': 'v4l2_input' } } },
        { id: 95, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Stream/Output/Video', 'media.name': 'meta-screen-cast-src' } } },
        { id: 105, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Stream/Input/Video', 'node.name': 'firefox' } } },
    ]);
    dump([{ id: 95, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Stream/Output/Video' } } }]); // state update, same node
    dump([{ id: 95, info: null }]);
    assert.deepEqual(events, [
        { type: 'start', session: 'pw:95', kind: 'unknown', at: 5 },
        { type: 'end', session: 'pw:95', at: 5 },
    ]);
});

test('KWin: the script excludes only this pid, probes the property first, and reports through the journal', () => {
    const s = excludeScript(4242, 'n1');
    assert.match(s, /w\.pid === 4242/);
    assert.match(s, /"excludeFromCapture" in probe\[0\]/);
    assert.match(s, /workspace\.windowAdded\.connect\(apply\)/);
    assert.match(includeScript(4242), /excludeFromCapture = false/);
    assert.equal(parseCapJournal('x\nNATIVELY_CAP n1 true\n', 'n1'), true);
    assert.equal(parseCapJournal('NATIVELY_CAP n1 false', 'n1'), false);
    assert.equal(parseCapJournal('NATIVELY_CAP other true', 'n1'), null);
});

test('backends: macOS and Windows get none; GNOME gets Mutter + PipeWire; KDE Wayland adds KWin', () => {
    for (const p of ['darwin', 'win32']) {
        assert.deepEqual(selectLinuxStealthBackends(p, { XDG_CURRENT_DESKTOP: 'GNOME' }), { captureHiding: null, primary: null, secondary: null });
        assert.equal(createLinuxStealthController({ platform: p, pid: 1, ops: {}, onUnavailable() {} }), null);
    }
    const gnome = selectLinuxStealthBackends('linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_SESSION_TYPE: 'wayland' });
    assert.equal(gnome.primary.name, 'gnome-mutter');
    assert.equal(gnome.secondary.name, 'pipewire');
    assert.equal(gnome.captureHiding, null);
    const kde = selectLinuxStealthBackends('linux', { XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland' });
    assert.equal(kde.captureHiding.name, 'kwin');
    assert.equal(kde.primary, null);
});

// ---- controller ---------------------------------------------------------

function fakeDetector(name, ok = true) {
    const det = { name, emit: null, fail: null, stopped: false };
    det.start = async (onEvent, onFailure) => { det.emit = onEvent; det.fail = onFailure; return ok; };
    det.stop = () => { det.stopped = true; };
    return det;
}

function fakeOps({ displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }], canMove = false, overlayOn = 1, connectors = { 'eDP-1': { x: 0, y: 0, width: 1920, height: 1080 } } } = {}) {
    const calls = [];
    return {
        calls,
        displays: () => displays,
        connectorOrigin: async (c) => connectors[c] ?? null,
        overlayDisplayId: () => overlayOn,
        canMoveWindows: () => canMove,
        moveOverlayTo: (id) => { calls.push(['move', id]); overlayOn = id; return true; },
        hideAll: () => calls.push(['hide']),
        restoreAll: () => calls.push(['restore']),
    };
}

const flush = () => new Promise((r) => setImmediate(r));

test('one screen: a full-screen share hides, a window share does nothing, the end restores', async () => {
    const primary = fakeDetector('gnome-mutter');
    const ops = fakeOps();
    const c = new LinuxStealthController({ pid: 1, captureHiding: null, primary, secondary: null, ops, onUnavailable() {} });
    assert.equal(await c.enable(), 'hide');
    primary.emit({ type: 'start', session: 'w', kind: 'window', at: 0 });
    await flush();
    assert.deepEqual(ops.calls, []);
    primary.emit({ type: 'start', session: 's', kind: 'monitor', connector: 'eDP-1', at: 0 });
    await flush();
    assert.deepEqual(ops.calls, [['hide']]);
    assert.equal(c.isHidingForShare(), true);
    primary.emit({ type: 'end', session: 'w', at: 0 });
    assert.deepEqual(ops.calls, [['hide']], 'the window share ending does not bring it back');
    primary.emit({ type: 'end', session: 's', at: 0 });
    assert.deepEqual(ops.calls, [['hide'], ['restore']]);
});

test('two screens on X11: moves off the shared screen; native Wayland (cannot move) hides instead', async () => {
    const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }];
    const connectors = { 'eDP-1': displays[0].bounds, 'DP-1': displays[1].bounds };
    const p1 = fakeDetector('gnome-mutter');
    const x11 = fakeOps({ displays, connectors, canMove: true, overlayOn: 1 });
    const c1 = new LinuxStealthController({ pid: 1, captureHiding: null, primary: p1, secondary: null, ops: x11, onUnavailable() {} });
    assert.equal(await c1.enable(), 'move');
    p1.emit({ type: 'start', session: 's', kind: 'monitor', connector: 'eDP-1', at: 0 });
    await flush(); await flush();
    assert.deepEqual(x11.calls, [['move', 2]]);
    // Sharing the OTHER screen: nothing to do.
    p1.emit({ type: 'start', session: 't', kind: 'monitor', connector: 'DP-1', at: 0 });
    await flush(); await flush();
    assert.deepEqual(x11.calls, [['move', 2], ['hide']], 'both screens shared now: never moved back onto eDP-1, hidden instead');

    const p2 = fakeDetector('gnome-mutter');
    const wl = fakeOps({ displays, connectors, canMove: false, overlayOn: 1 });
    const c2 = new LinuxStealthController({ pid: 1, captureHiding: null, primary: p2, secondary: null, ops: wl, onUnavailable() {} });
    assert.equal(await c2.enable(), 'hide');
    p2.emit({ type: 'start', session: 's', kind: 'monitor', connector: 'eDP-1', at: 0 });
    await flush(); await flush();
    assert.deepEqual(wl.calls, [['hide']]);
});

test('unknown share kind (PipeWire only) is treated as a full screen', async () => {
    const secondary = fakeDetector('pipewire');
    const ops = fakeOps();
    const c = new LinuxStealthController({ pid: 1, captureHiding: null, primary: null, secondary, ops, onUnavailable() {} });
    assert.equal(await c.enable(), 'hide');
    secondary.emit({ type: 'start', session: 'pw:1', kind: 'unknown', at: 0 });
    await flush();
    assert.deepEqual(ops.calls, [['hide']]);
});

test('next to GNOME, PipeWire only reports shares already running when the switch went on', async () => {
    let t = 0;
    const primary = fakeDetector('gnome-mutter');
    const secondary = fakeDetector('pipewire');
    const ops = fakeOps();
    const c = new LinuxStealthController({ pid: 1, captureHiding: null, primary, secondary, ops, onUnavailable() {}, now: () => t });
    await c.enable();
    secondary.emit({ type: 'start', session: 'pw:9', kind: 'unknown', at: 0 }); // initial dump
    await flush();
    assert.deepEqual(ops.calls, [['hide']]);
    secondary.emit({ type: 'end', session: 'pw:9', at: 0 });
    assert.deepEqual(ops.calls, [['hide'], ['restore']]);
    t = 10_000;
    secondary.emit({ type: 'start', session: 'pw:10', kind: 'unknown', at: 0 }); // a later window share Mutter already classified
    await flush();
    assert.deepEqual(ops.calls, [['hide'], ['restore']]);
});

test('no detector can start: unavailable, and the switch must stay off', async () => {
    const c = new LinuxStealthController({ pid: 1, captureHiding: null, primary: fakeDetector('gnome-mutter', false), secondary: fakeDetector('pipewire', false), ops: fakeOps(), onUnavailable() {} });
    assert.equal(await c.enable(), 'unavailable');
    assert.equal(c.mode(), 'unavailable');
});

test('the detector dying turns the switch off and brings hidden windows back', async () => {
    const primary = fakeDetector('gnome-mutter');
    const ops = fakeOps();
    let reason = null;
    const c = new LinuxStealthController({ pid: 1, captureHiding: null, primary, secondary: null, ops, onUnavailable: (r) => { reason = r; } });
    await c.enable();
    primary.emit({ type: 'start', session: 's', kind: 'monitor', at: 0 });
    await flush();
    primary.fail('dbus-monitor exited (1)');
    await flush();
    assert.equal(reason, 'dbus-monitor exited (1)');
    assert.deepEqual(ops.calls, [['hide'], ['restore']]);
});

test('KWin capture hiding confirmed: no detection needed, mode says hidden from shares; disable undoes it', async () => {
    let disabled = false;
    const captureHiding = { name: 'kwin', enable: async () => true, disable: async () => { disabled = true; } };
    const secondary = fakeDetector('pipewire');
    const c = new LinuxStealthController({ pid: 1, captureHiding, primary: null, secondary, ops: fakeOps(), onUnavailable() {} });
    assert.equal(await c.enable(), 'capture-hiding');
    assert.equal(secondary.emit, null, 'detection not started');
    await c.disable();
    assert.equal(disabled, true);
});

test('KWin without the property (Plasma < 6.6) falls back to detection', async () => {
    const captureHiding = { name: 'kwin', enable: async () => false, disable: async () => {} };
    const secondary = fakeDetector('pipewire');
    const c = new LinuxStealthController({ pid: 1, captureHiding, primary: null, secondary, ops: fakeOps(), onUnavailable() {} });
    assert.equal(await c.enable(), 'hide');
});

test('Mutter DisplayConfig: connector to logical monitor origin (real GNOME 50 shape)', () => {
    const json = JSON.stringify({ type: 'ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv}', data: [1, [], [
        [0, 0, 1.0, 0, true, [['eDP-1', 'BOE', '0x0', '0x0']], {}],
        [1920, 0, 1.0, 0, false, [['DP-1', 'DEL', 'U27', 'X']], {}],
    ], {}] });
    assert.deepEqual(parseLogicalMonitorOrigin(json, 'DP-1'), { x: 1920, y: 0 });
    assert.deepEqual(parseLogicalMonitorOrigin(json, 'eDP-1'), { x: 0, y: 0 });
    assert.equal(parseLogicalMonitorOrigin(json, 'HDMI-1'), null);
    assert.equal(parseLogicalMonitorOrigin('not json', 'DP-1'), null);
});
