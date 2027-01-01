// During a meeting three watchers ask who holds the microphone, every 2 s each (the call
// detection, the auto stop, the desktop call names). On a Mac one question stands on the main
// thread for 6.7 ms and works as long again in coreaudiod: up to 600 ms a minute, more than
// everything else the main process does in a meeting (29 Dec 2026, M4). They share one answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { shareMicUsers, withSharedMicUsers, MIC_USERS_FRESH_MS } = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/meetingDetection/sharedMicUsers.js')).href);

const setup = (answers = () => [{ pid: 1 }]) => {
    const s = { t: 1000, asked: 0 };
    s.get = shareMicUsers(() => { s.asked++; return answers(s); }, () => s.t);
    return s;
};

test('three watchers at 2 s each cost about one question in 2 s, not three', () => {
    const s = setup();
    const at = [];
    for (let k = 0; k < 30; k++) at.push(k * 2000, k * 2000 + 700, k * 2000 + 1300);
    for (const t of at) { s.t = 1000 + t; s.get(); }
    assert.equal(at.length, 90);
    assert.equal(s.asked, 30);
});

test('one watcher alone always gets a new answer: outside a meeting nothing changes', () => {
    assert.ok(MIC_USERS_FRESH_MS < 2000 - 200, 'shorter than one poll, also one that came early');
    const s = setup((x) => [{ pid: x.asked }]);
    for (let k = 0; k < 10; k++) { s.t = 1000 + k * 2000 - (k % 2) * 150; assert.deepEqual(s.get(), [{ pid: k + 1 }]); }
});

test('an answer that failed is nobody else\'s: the next one asks again', () => {
    const s = setup((x) => (x.asked === 1 ? null : [{ pid: 7 }]));
    assert.equal(s.get(), null);
    s.t += 10;
    assert.deepEqual(s.get(), [{ pid: 7 }]);
    assert.equal(s.asked, 2);
});

test('a question that throws is not kept, and an empty list is an answer', () => {
    let n = 0; let t = 0;
    const get = shareMicUsers(() => { n++; if (n === 1) throw new Error('coreaudiod restarted'); return []; }, () => t);
    assert.throws(get, /coreaudiod/);
    assert.deepEqual(get(), []);
    t += 100;
    assert.deepEqual(get(), []);
    assert.equal(n, 2);
});

test('a clock that went back asks again', () => {
    const s = setup();
    s.get(); s.t -= 5000; s.get();
    assert.equal(s.asked, 2);
});

test('the rest of the native module stays what it is, and one without the question stays without it', () => {
    const shared = () => [];
    const native = { getMicUsers: () => null, getVisibleWindows: () => ['w'], readCallTree: async () => 'tree' };
    const out = withSharedMicUsers(native, shared);
    assert.equal(out.getMicUsers, shared);
    assert.equal(out.getVisibleWindows, native.getVisibleWindows);
    assert.equal(out.readCallTree, native.readCallTree);
    const old = { readCallTree: async () => null };
    assert.equal(withSharedMicUsers(old, shared), old, 'an old binary: the watchers say themselves what is missing');
    assert.equal(withSharedMicUsers(null, shared), null);
});

test('the real binary keeps all its functions', (t) => {
    const file = path.join(root, 'native-module', `index.${process.platform === 'win32' ? 'win32-x64-msvc' : `${process.platform}-${process.arch}`}.node`);
    if (!fs.existsSync(file)) return t.skip('no binary for this computer');
    const native = createRequire(import.meta.url)(file);
    const out = withSharedMicUsers(native, () => []);
    for (const name of ['getVisibleWindows', 'inputInUse', 'readCallTree']) assert.equal(out[name], native[name], name);
});

test('the app hands the shared answer to all three watchers, and asks anew for the microphone it follows when a meeting starts', () => {
    const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const after = (from, to) => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));
    assert.match(after('private readonly meetingAutoStop', 'live: liveMeetings'), /native: \{ getMicUsers: sharedMicUsers \}/);
    assert.match(after('const meetingDetector = wireMeetingDetection({', 'isMeetingActive:'), /native: withSharedMicUsers\(loadNativeModule\(\), sharedMicUsers\)/);
    assert.match(after('private startDesktopCallSpeakers(', 'new DesktopCallSpeakers({'), /const native = withSharedMicUsers\(loadNativeModule\(\) as any, sharedMicUsers\)/);
    assert.match(after('private async followedInputDeviceId', 'private async reconfigureAudio'), /loadNativeModule\(\) as any\)\?\.getMicUsers\?\.\(\)/);
});
