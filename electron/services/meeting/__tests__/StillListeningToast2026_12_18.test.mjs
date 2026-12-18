// "Still in a meeting?" (services/meeting/stillListeningToast.ts): the OS
// notification that comes with auto-stop's one-minute notice, Granola-style.
// Asked for by a customer whose meeting ran overnight behind a hidden overlay
// (2026-12-18). Electron's Notification, the platform and the clock are
// injected: both the macOS and the Windows close semantics run here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const dist = (p) => path.resolve(root, 'dist-electron/electron/services', p);
const { createStillListeningToast, stillListeningText, closedByUser } = require(dist('meeting/stillListeningToast.js'));
const { createMeetingAutoStop } = require(dist('meeting/wireMeetingAutoStop.js'));

const MIN = 60_000;
const T0 = 1_800_000_000_000;

function fakeNotification(options) {
    const handlers = {};
    return {
        options,
        shown: 0,
        closed: 0,
        handlers,
        show() { this.shown += 1; },
        close() { this.closed += 1; },
        on(ev, fn) { (handlers[ev] ??= []).push(fn); },
        emit(ev, ...a) { for (const fn of handlers[ev] ?? []) fn(...a); },
    };
}

function rig({ platform = 'darwin', blocked = false, supported = true } = {}) {
    const made = [];
    const logs = [];
    let kept = 0;
    let isBlocked = blocked;
    const toast = createStillListeningToast({
        platform,
        create: (options) => {
            if (!supported) return null;
            const n = fakeNotification(options);
            made.push(n);
            return n;
        },
        blocked: () => isBlocked,
        onKeepListening: () => { kept += 1; },
        log: (l) => logs.push(l),
    });
    return { toast, made, logs, kept: () => kept, setBlocked: (v) => { isBlocked = v; } };
}

test('text: title, the silence so far, and one Keep listening button', () => {
    assert.deepEqual(stillListeningText(14), {
        title: 'Still in a meeting?',
        body: 'Nothing has been said for 14 minutes. Natively stops listening in a minute.',
        action: 'Keep listening',
    });
    assert.match(stillListeningText(1).body, /for 1 minute\./);
    assert.match(stillListeningText(0).body, /for 1 minute\./, 'never "0 minutes"');
});

for (const platform of ['darwin', 'win32']) {
    test(`${platform}: shown silent with the button; the button and a click both keep listening, once`, () => {
        const r = rig({ platform });
        assert.equal(r.toast.show(14), true);
        const n = r.made[0];
        assert.equal(n.shown, 1);
        assert.equal(n.options.silent, true);
        assert.deepEqual(n.options.actions, [{ type: 'button', text: 'Keep listening' }]);
        n.emit('action', { actionIndex: 0 });
        n.emit('click');
        assert.equal(r.kept(), 1, 'one Keep going however it was answered');
    });

    test(`${platform}: the legacy positional action index still counts; another index does not`, () => {
        const r = rig({ platform });
        r.toast.show(14);
        r.made[0].emit('action', {}, 1);
        assert.equal(r.kept(), 0);
        r.made[0].emit('action', {}, 0);
        assert.equal(r.kept(), 1);
    });

    test(`${platform}: the notice clearing closes it, and its late close is not the user's`, () => {
        const r = rig({ platform });
        r.toast.show(14);
        const n = r.made[0];
        r.toast.close();
        assert.equal(n.closed, 1);
        n.emit('close', { reason: 'userCanceled' });
        n.emit('click');
        assert.equal(r.kept(), 0, 'a closed notification keeps nothing going');
        r.toast.close();
        assert.equal(n.closed, 1, 'closing twice is a no-op');
    });

    test(`${platform}: a new notice replaces the last notification`, () => {
        const r = rig({ platform });
        r.toast.show(14);
        r.toast.show(29);
        assert.equal(r.made[0].closed, 1);
        assert.equal(r.made.length, 2);
        assert.match(r.made[1].options.body, /29 minutes/);
    });

    test(`${platform}: Undetectable or a disguise: no notification at all`, () => {
        const r = rig({ platform, blocked: true });
        assert.equal(r.toast.show(29), false);
        assert.equal(r.made.length, 0);
        assert.ok(r.logs.some((l) => /Undetectable or a disguise/.test(l)));
    });
}

test('a gate that throws counts as blocked; an OS without notifications shows nothing', () => {
    const t = createStillListeningToast({ platform: 'darwin', create: () => { throw new Error('should not be called'); }, blocked: () => { throw new Error('boom'); }, onKeepListening: () => {}, log: () => {} });
    assert.equal(t.show(14), false);
    const r = rig({ supported: false });
    assert.equal(r.toast.show(14), false);
});

test('close semantics: on Windows only the user\'s dismissal forgets it (a timed-out toast in the Action Center stays closable); on macOS any close', () => {
    assert.equal(closedByUser('win32', 'userCanceled'), true);
    assert.equal(closedByUser('win32', 'timedOut'), false);
    assert.equal(closedByUser('win32', undefined), false);
    assert.equal(closedByUser('darwin', undefined), true);

    const w = rig({ platform: 'win32' });
    w.toast.show(14);
    w.made[0].emit('close', { reason: 'timedOut' });
    w.toast.close();
    assert.equal(w.made[0].closed, 1, 'timed out into the Action Center: the clear still removes it');

    const m = rig({ platform: 'darwin' });
    m.toast.show(14);
    m.made[0].emit('close', {});
    m.toast.close();
    assert.equal(m.made[0].closed, 0, 'macOS: already gone, nothing to close');
});

test('the OS refusing to show it (macOS notifications off) is logged and forgotten', () => {
    const r = rig();
    r.toast.show(14);
    r.made[0].emit('failed', {}, 'UNErrorDomain 1');
    r.toast.close();
    assert.equal(r.made[0].closed, 0);
    assert.ok(r.logs.some((l) => /did not show the notification: UNErrorDomain 1/.test(l)));
});

// ── the wiring hands the silence so far to the notification ──────────────

function wiring({ minutes = 15, undetectable = false, platform = 'darwin' } = {}) {
    let now = T0;
    const notices = [];
    const auto = createMeetingAutoStop({
        platform,
        self: platform === 'win32' ? { pid: 1, execPath: 'C:\\Natively\\Natively.exe' } : { pid: 1, execPath: '/Applications/Natively.app/Contents/MacOS/Natively' },
        native: { getMicUsers: () => [] },
        live: { list: () => [], keys: () => [], on() {}, off() {} },
        metadata: () => null,
        speakerNames: () => ({ me: 'Me', them: 'Speaker 1' }),
        settings: () => ({ enabled: true, inactivityMinutes: minutes }),
        generate: null,
        stopMeeting: () => {},
        notify: (stopsAt, info) => notices.push({ stopsAt, info }),
        log: () => {},
        now: () => now,
        setInterval: () => 1,
        clearInterval: () => {},
    });
    auto.start({ ambientChat: false, undetectable });
    const advance = (ms, step = 2_000) => {
        const end = now + ms;
        while (now < end) { now = Math.min(end, now + step); auto.detector?.tick(); }
    };
    return { auto, notices, advance };
}

for (const platform of ['darwin', 'win32']) {
    test(`wiring (${platform}): the notice carries 14 silent minutes; the clear carries none`, () => {
        const w = wiring({ platform });
        w.advance(14 * MIN);
        const shown = w.notices.find((n) => n.stopsAt !== null);
        assert.deepEqual(shown?.info, { silentMinutes: 14 });
        w.auto.keepGoing();
        assert.deepEqual(w.notices.at(-1), { stopsAt: null, info: undefined });
    });

    test(`wiring (${platform}): under Undetectable the notice says 29 minutes (the 30-minute floor)`, () => {
        const w = wiring({ platform, undetectable: true });
        w.advance(14 * MIN);
        assert.equal(w.notices.length, 0, 'nothing at 14 minutes under Undetectable');
        w.advance(15 * MIN);
        assert.deepEqual(w.notices.find((n) => n.stopsAt !== null)?.info, { silentMinutes: 29 });
    });
}

test('wiring: a longer setting is what the notice says', () => {
    const w = wiring({ minutes: 45, undetectable: true });
    w.advance(44 * MIN);
    assert.deepEqual(w.notices.find((n) => n.stopsAt !== null)?.info, { silentMinutes: 44 });
});

test('main: the notice shows or closes the notification, gated like the meeting detection offer, Keep listening = Keep going', () => {
    const main = readFileSync(path.resolve(root, 'electron/main.ts'), 'utf8');
    assert.match(main, /notify: \(stopsAt, info\) => \{[\s\S]{0,600}if \(stopsAt !== null && info\) this\.stillListeningToast\.show\(info\.silentMinutes\);\s*else this\.stillListeningToast\.close\(\);/);
    assert.match(main, /blocked: \(\) => nativePromptsBlocked\(\(\) => this\.isUndetectable\) \|\| this\.getDisguise\(\) !== 'none'/);
    assert.match(main, /onKeepListening: \(\) => this\.meetingAutoStop\.keepGoing\(\)/);
    // Undetectable or a disguise switched on takes down one already up.
    assert.match(main, /this\.meetingAutoStop\.setUndetectable\(state\)[^\n]*\n[^\n]*\n\s*if \(state\) try \{ this\.stillListeningToast\.close\(\) \}/);
    assert.match(main, /set\('disguiseMode', mode\);[\s\S]{0,200}if \(mode !== 'none'\) try \{ this\.stillListeningToast\.close\(\) \}/);
});
