// Linux compositor adapters: pure parsers on fixture output, adapter logic on an
// injected exec. Sway/Hyprland are fixture-only (not run on those compositors).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const d = (p) => require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services/linuxWm', p));
const { detectWm, createLinuxWm, withExecutable } = d('index.js');
const { parseKwinJournal, aotScript, dumpScript, BROWSER_CLASS } = d('kwin.js');
const { parseSwayTree, createSwayWm } = d('sway.js');
const { parseHyprClients, createHyprlandWm } = d('hyprland.js');
const gnome = d('gnome.js');

test('detectWm: per-compositor env; other OSes and unknown desktops have none', () => {
    assert.equal(detectWm('linux', { HYPRLAND_INSTANCE_SIGNATURE: 'x' }), 'hyprland');
    assert.equal(detectWm('linux', { SWAYSOCK: '/run/s' }), 'sway');
    assert.equal(detectWm('linux', { XDG_CURRENT_DESKTOP: 'KDE' }), 'kwin');
    assert.equal(detectWm('linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), 'gnome');
    assert.equal(detectWm('linux', { XDG_CURRENT_DESKTOP: 'XFCE' }), null);
    assert.equal(detectWm('darwin', { XDG_CURRENT_DESKTOP: 'GNOME' }), null);
    assert.equal(detectWm('win32', { XDG_CURRENT_DESKTOP: 'GNOME' }), null);
    assert.equal(detectWm('darwin', { XDG_CURRENT_DESKTOP: 'KDE' }), null);
    assert.equal(detectWm('win32', { SWAYSOCK: '/x' }), null);
    assert.equal(createLinuxWm('linux', { XDG_CURRENT_DESKTOP: 'GNOME' }, async () => null)?.name, 'gnome');
    assert.equal(createLinuxWm('darwin', { XDG_CURRENT_DESKTOP: 'GNOME' }, async () => null), null);
    assert.equal(createLinuxWm('win32', { XDG_CURRENT_DESKTOP: 'GNOME' }, async () => null), null);
    assert.equal(createLinuxWm('linux', {}, async () => null), null);
});

test('kwin: journal line with the nonce parses; other nonces and junk do not', () => {
    const json = JSON.stringify([{ pid: 12, title: 'Meet - abc', cls: 'brave-browser' }, { pid: 0, title: 'x', cls: 'y' }]);
    const text = `noise\nNATIVELY_WM other [{"pid":1}]\nNATIVELY_WM abc123 ${json}\n`;
    assert.deepEqual(parseKwinJournal(text, 'abc123'), [{ pid: 12, owner: 'brave-browser', title: 'Meet - abc' }]);
    assert.equal(parseKwinJournal(text, 'zzz'), null);
    assert.equal(parseKwinJournal('NATIVELY_WM abc123 {not json', 'abc123'), null);
});

test('kwin: scripts embed values as JSON (no injection through a title)', () => {
    const s = aotScript(42.9, 'a"); evil(); ("');
    assert.ok(s.includes('w.pid === 42 '));
    assert.ok(s.includes(JSON.stringify('a"); evil(); ("')));
    assert.ok(dumpScript('n1').includes('NATIVELY_WM n1 '));
});

const SWAY = JSON.stringify({ id: 1, nodes: [{ id: 2, nodes: [
    { id: 3, pid: 111, name: 'Zoom Meeting', app_id: null, window_properties: { class: 'zoom' }, nodes: [] },
    { id: 4, pid: 222, name: 'Natively', app_id: 'natively', nodes: [] }], floating_nodes: [] }], floating_nodes: [{ id: 5, pid: 333, name: 'pip', app_id: 'firefox' }] });

test('sway: tree flattened, xwayland class used, floating included', () => {
    assert.deepEqual(parseSwayTree(SWAY).map((w) => [w.pid, w.owner, w.title]),
        [[111, 'zoom', 'Zoom Meeting'], [222, 'natively', 'Natively'], [333, 'firefox', 'pip']]);
    assert.equal(parseSwayTree('nope'), null);
});

test('sway: always-on-top targets con_id of the exact pid+title, argv only', async () => {
    const calls = [];
    const wm = createSwayWm(async (argv) => { calls.push(argv); return argv.includes('get_tree') ? SWAY : ''; });
    assert.equal(await wm.setAlwaysOnTop(222, 'Natively'), true);
    assert.deepEqual(calls.at(-1), ['swaymsg', '[con_id=4] floating enable, sticky enable']);
    assert.equal(await wm.setAlwaysOnTop(222, 'other title'), false);
});

const HYPR = JSON.stringify([
    { address: '0xa', pid: 10, title: 'Natively', class: 'natively', mapped: true, hidden: false, floating: false, pinned: false },
    { address: '0xb', pid: 11, title: 'ghost', class: 'x', mapped: false },
    { address: '0xc', pid: 12, title: 'Natively', class: 'natively', mapped: true, floating: true, pinned: true }]);

test('hyprland: unmapped clients dropped; pin only when needed', async () => {
    assert.deepEqual(parseHyprClients(HYPR).map((w) => w.pid), [10, 12]);
    const calls = [];
    const wm = createHyprlandWm(async (argv) => { calls.push(argv.join(' ')); return argv[1] === 'clients' ? HYPR : 'ok'; });
    assert.equal(await wm.setAlwaysOnTop(10, 'Natively'), true);
    assert.deepEqual(calls.slice(1), ['hyprctl dispatch setfloating address:0xa', 'hyprctl dispatch pin address:0xa']);
    calls.length = 0;
    assert.equal(await wm.setAlwaysOnTop(12, 'Natively'), true);
    assert.equal(calls.length, 1); // already floating + pinned: no toggle
});

test('withExecutable: adds path/owner from /proc, keeps the window when unreadable', () => {
    assert.deepEqual(withExecutable({ pid: 5, owner: 'cls', title: 't' }, () => '/opt/zoom/zoom'), { pid: 5, owner: 'zoom', title: 't', path: '/opt/zoom/zoom' });
    assert.deepEqual(withExecutable({ pid: 5, owner: 'cls', title: 't' }, () => { throw new Error('x'); }), { pid: 5, owner: 'cls', title: 't' });
});

test('kwin: the journal dump carries titles only for browsers', () => {
    assert.ok(dumpScript('n1').includes('browser.test(w.resourceClass) ? w.caption : ""'));
    for (const c of ['brave-browser', 'firefox', 'Google-chrome', 'chromium']) assert.ok(BROWSER_CLASS.test(c), c);
    for (const c of ['org.kde.konsole', 'code', 'org.keepassxc.KeePassXC', 'zoom']) assert.ok(!BROWSER_CLASS.test(c), c);
});

test('window poller reads on demand, not on a timer', async () => {
    const { startWindowPoller } = d('index.js');
    let reads = 0, t = 0;
    const wm = { name: 'kwin', listWindows: async () => { reads++; return [{ pid: 1, owner: 'x', title: 'y' }]; }, setAlwaysOnTop: async () => true };
    const p = startWindowPoller(wm, 10_000, () => t);
    assert.equal(reads, 0, 'nothing runs until asked');
    assert.equal(p.get(), null);
    await new Promise((r) => setImmediate(r));
    assert.equal(reads, 1);
    assert.equal(p.get().length, 1);
    t = 5_000; p.get(); await new Promise((r) => setImmediate(r));
    assert.equal(reads, 1, 'fresh enough');
    t = 10_000; p.get(); await new Promise((r) => setImmediate(r));
    assert.equal(reads, 2, 'stale: one refresh');
    p.stop(); t = 99_000; p.get(); await new Promise((r) => setImmediate(r));
    assert.equal(reads, 2, 'stopped');
});

test('pinTitle makes a per-call unique title that keeps the visible text', () => {
    const { pinTitle } = d('types.js');
    const a = pinTitle('Natively', 'aa'), b = pinTitle('Natively', 'bb');
    assert.notEqual(a, b);
    assert.ok(a.startsWith('Natively'));
});

test('gnome: MakeAbove goes to busctl with pid and title as verbatim argv', async () => {
    const calls = [];
    const wm = gnome.createGnomeWm(async (argv) => { calls.push(argv); return 'u 1\n'; });
    assert.equal(wm.name, 'gnome');
    assert.ok(wm.setupHint.includes(`gnome-extensions enable ${gnome.GNOME_EXTENSION_UUID}`));
    const title = 'Natively \u2063ab"; $(x)';
    assert.equal(await wm.setAlwaysOnTop(42.7, title), true);
    assert.deepEqual(calls[0].slice(-4), ['MakeAbove', 'us', '42', title]);
    assert.equal(calls[0][0], 'busctl');
    assert.equal(await wm.listWindows(), null);
    assert.equal(calls.length, 1, 'listWindows does not call out');
});

test('gnome: no extension, no match or junk reply is "not applied"', async () => {
    assert.equal(await gnome.createGnomeWm(async () => null).setAlwaysOnTop(1, 't'), false);
    assert.equal(await gnome.createGnomeWm(async () => 'u 0\n').setAlwaysOnTop(1, 't'), false);
    assert.equal(await gnome.createGnomeWm(async () => 's "x"').setAlwaysOnTop(1, 't'), false);
    assert.equal(gnome.parseMakeAboveReply('u 3'), 3);
    assert.equal(gnome.parseMakeAboveReply('nope'), null);
});

test('gnome: extension dir follows XDG_DATA_HOME, else ~/.local/share', () => {
    assert.equal(gnome.userExtensionDir({ XDG_DATA_HOME: '/x/data' }, '/home/u'), path.join('/x/data', 'gnome-shell', 'extensions', gnome.GNOME_EXTENSION_UUID));
    assert.equal(gnome.userExtensionDir({ XDG_DATA_HOME: 'relative' }, '/home/u'), path.join('/home/u', '.local', 'share', 'gnome-shell', 'extensions', gnome.GNOME_EXTENSION_UUID));
    assert.equal(gnome.userExtensionDir({}, '/home/u'), path.join('/home/u', '.local', 'share', 'gnome-shell', 'extensions', gnome.GNOME_EXTENSION_UUID));
});

test('gnome: bundled extension installs, is then current, and updates when newer', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const src = path.join(root, 'assets', 'linux', 'gnome-shell-extension', gnome.GNOME_EXTENSION_UUID);
    const meta = JSON.parse(fs.readFileSync(path.join(src, 'metadata.json'), 'utf8'));
    assert.equal(meta.uuid, gnome.GNOME_EXTENSION_UUID, 'metadata uuid must match the dir name the Shell loads');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-gnome-ext-'));
    try {
        const dest = path.join(tmp, 'ext');
        assert.equal(gnome.installGnomeExtension(src, dest), 'installed');
        assert.ok(fs.existsSync(path.join(dest, 'extension.js')));
        assert.equal(gnome.installGnomeExtension(src, dest), 'current');
        fs.writeFileSync(path.join(dest, 'metadata.json'), JSON.stringify({ ...meta, version: meta.version - 1 }));
        assert.equal(gnome.installGnomeExtension(src, dest), 'updated');
        assert.equal(gnome.installGnomeExtension(path.join(tmp, 'missing'), dest), 'failed');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('compositor pin (and the GNOME extension) only for native Wayland windows', async () => {
    const { needsCompositorPin } = d('index.js');
    const { resolveLinuxDisplayBackend } = await import(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/lib/linuxPlatformPolicy.mjs'));
    const wl = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' };
    const pin = (platform, ozone, env) => needsCompositorPin(resolveLinuxDisplayBackend(platform, ozone, env));
    assert.equal(pin('linux', '', wl), true, 'native Wayland on GNOME: pin via compositor');
    assert.equal(pin('linux', 'wayland', wl), true);
    assert.equal(pin('linux', 'x11', wl), false, 'XWayland (--ozone-platform=x11): _NET_WM_STATE_ABOVE is enough');
    assert.equal(pin('linux', '', { DISPLAY: ':0' }), false, 'plain X11 session');
    assert.equal(pin('linux', '', {}), false);
    assert.equal(pin('darwin', '', wl), false);
    assert.equal(pin('win32', 'x11', wl), false);
});
