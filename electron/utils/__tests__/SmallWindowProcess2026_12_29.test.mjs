// The small windows share the pill's page process (2026-12-29).
//
// Pill, width toggle, quick settings, model picker and area cropper each had a
// renderer process of their own, about 30 MB apiece. Opened through the pill
// (window.open on about:blank) they run in its process; every one of them is
// still built by its own helper, and in a process of its own whenever the pill
// cannot open it.
//
// This tests the module with a stand-in for the pill. That Electron really puts
// the windows into one process, with their bridge, was checked in the running
// app on macOS. Same code on Windows, not run there.
//
// Run: node --test electron/utils/__tests__/SmallWindowProcess2026_12_29.test.mjs  (after npm run build:electron)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { SmallWindowProcess, aroundPage } = require(path.join(ROOT, 'dist-electron/electron/utils/smallWindowProcess.js'));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** The pill: its page runs window.open, and Electron asks the app's one window.open rule. */
function pill({ url = 'file:///app/index.html?window=overlay-pill', crashed = false, loading = false, opens = true, throws = false, hangs = false, blank = 'loads' } = {}) {
  const asked = []; let small = null;
  const contents = {
    id: 7, isDestroyed: () => false, isCrashed: () => crashed, isLoading: () => loading, getURL: () => url,
    executeJavaScript(code, gesture) {
      asked.push({ code, gesture });
      if (hangs) return new Promise(() => {});
      if (throws) return Promise.reject(new Error('page gone'));
      const [, target, frameName] = /window\.open\('([^']*)', "([^"]*)"\)/.exec(code);
      const answer = opens ? small.answer(contents, { url: target, frameName }) : null;
      if (answer?.action !== 'allow') return Promise.resolve(false);
      // about:blank starts AFTER createWindow has returned, and takes a moment. A
      // load the helper starts before it is over counts as aborted in Electron.
      const page = Object.assign(new EventEmitter(), { page: asked.length, closed: false, blankDone: false, crashed: false, throttled: true, setBackgroundThrottling(on) { this.throttled = on; }, isDestroyed() { return this.closed; }, isCrashed() { return this.crashed; }, close() { this.closed = true; this.emit('destroyed'); } });
      if (blank === 'loads') setTimeout(() => { page.blankDone = true; page.emit('did-stop-loading'); }, 5);
      if (blank === 'crashes') setTimeout(() => { page.crashed = true; page.emit('did-stop-loading'); }, 5);
      if (blank === 'goes away') setTimeout(() => page.close(), 5);
      contents.pages.push(page); contents.answers.push(answer);
      const got = answer.createWindow({ webContents: page, show: true, width: 800 });
      contents.returned.push(got);
      return Promise.resolve(true);
    },
    pages: [], answers: [], returned: [],
  };
  return { window: { isDestroyed: () => false, webContents: contents }, contents, asked, connect(s) { small = s; } };
}
/** One of the helpers' windows. */
function small(extra = {}) {
  const built = [];
  return { built, spec: { name: 'settings', webPreferences: { contextIsolation: true, preload: '/app/preload.js' }, needed: () => built.length === 0,
    build(page) { built.push(page ?? 'own process'); return { webContents: page ?? {} }; }, ...extra } };
}
function setup(pillOptions, options = {}) { const p = pill(pillOptions); const s = new SmallWindowProcess(() => p.window, { waitMs: 40, enabled: true, ...options }); p.connect(s); return { p, s }; }

test('a small window is built around a page the pill opened', async () => {
  const { p, s } = setup(); const w = small();
  s.open(w.spec); await tick();
  assert.deepEqual(w.built, [], 'not while the blank page is still loading: the real load would count as aborted');
  await tick(15); assert.equal(w.built.length, 1); assert.equal(w.built[0], p.contents.pages[0]); assert.equal(w.built[0].blankDone, true);
  assert.equal(p.contents.returned[0], p.contents.pages[0], 'Electron is handed that same page back');
  assert.equal(p.asked[0].gesture, true, 'or the popup blocker refuses it');
  await tick(60); assert.equal(w.built.length, 1, 'and not a second time when the wait is over');
});

test('it gets the page settings of its own helper, sees through, and outlives the pill', async () => {
  const { p, s } = setup(); const w = small(); s.open(w.spec); await tick();
  const [a] = p.contents.answers;
  assert.deepEqual(a.overrideBrowserWindowOptions.webPreferences, w.spec.webPreferences);
  assert.equal(a.overrideBrowserWindowOptions.transparent, true);
  assert.equal(a.overrideBrowserWindowOptions.backgroundColor, '#00000000');
  assert.equal(a.outlivesOpener, true);
});

for (const [why, options] of [['has crashed', { crashed: true }], ['is still loading', { loading: true }], ['has no page yet', { url: '' }], ['refuses', { opens: false }], ['throws', { throws: true }], ['does not answer', { hangs: true }]]) {
  test(`the pill ${why}: the window gets a process of its own, once`, async () => {
    const { s } = setup(options); const w = small(); s.open(w.spec); await tick(80);
    assert.deepEqual(w.built, ['own process']);
  });
}

for (const [why, blank] of [['never finishes', 'hangs'], ['crashes', 'crashes'], ['goes away', 'goes away']]) {
  test(`the blank page ${why}: it is closed and the window gets a process of its own, once`, async () => {
    const { p, s } = setup({ blank }); const w = small(); s.open(w.spec); await tick(90);
    assert.deepEqual(w.built, ['own process']); assert.equal(p.contents.pages[0].closed, true);
  });
}

for (const [asks, throttled] of [[undefined, true], [true, true], [false, false]]) {
  test(`backgroundThrottling ${asks}: applied to the page, Electron does not do it for a page it is given`, async () => {
    const { p, s } = setup(); const w = small({ webPreferences: { backgroundThrottling: asks } }); s.open(w.spec); await tick(20);
    assert.equal(p.contents.pages[0].throttled, throttled);
  });
}

for (const [when, options] of [['while it is being asked', { throws: true }], ['while the blank page loads', {}]]) {
  test(`the app quits ${when}: no new window comes up, and no page stays`, async () => {
    const { p, s } = setup(options); const w = small(); s.open(w.spec); p.window.isDestroyed = () => true; await tick(90);
    assert.deepEqual(w.built, []); assert.equal(p.contents.pages.every((page) => page.closed), true);
  });
}

// 3.3.5 on Windows, 2026-12-30: 5 of 80 quits. Electron had told every window to close, the pill was not gone
// yet, and the window built then kept the app running: nothing on the screen, its database closed.
for (const [when, pillOptions, ms] of [['before the pill has answered', { hangs: true }, 0], ['while the blank page loads', {}, 0], ['before the wait is over', { blank: 'never' }, 10]]) {
  test(`the app quits ${when} and the pill is still there: no window is built, and no page stays`, async () => {
    let quitting = false; const { p, s } = setup(pillOptions, { quitting: () => quitting }); const w = small();
    s.open(w.spec); await tick(ms); quitting = true; await tick(80);
    assert.deepEqual(w.built, []); assert.ok(p.contents.pages.every((page) => page.closed));
  });
}

test('the app is quitting already: nothing is asked, nothing is built, and a page asked for before is refused', async () => {
  let quitting = true; const { p, s } = setup({}, { quitting: () => quitting }); const w = small();
  s.open(w.spec); await tick(); assert.equal(p.asked.length, 0); assert.deepEqual(w.built, []);
  quitting = false; const late = setup({ hangs: true }, { quitting: () => quitting }); late.s.open(w.spec); quitting = true;
  const [, frameName] = /, "([^"]*)"\)/.exec(late.p.asked[0].code);
  assert.deepEqual(late.s.answer(late.p.contents, { url: 'about:blank', frameName }), { action: 'deny' });
});

test('clicked while the blank page loads: the window built for the click stays the only one, the page is closed', async () => {
  const { p, s } = setup(); const w = small(); s.open(w.spec); await tick(); assert.equal(p.contents.pages.length, 1);
  w.spec.build(); // the click
  await tick(80); assert.deepEqual(w.built, ['own process']); assert.equal(p.contents.pages[0].closed, true);
});

test("Electron never gets the helper's own settings object: it keeps the window's page in it, for the next window too", async () => {
  const mine = Object.freeze({ contextIsolation: true }); const settings = { width: 5, webPreferences: mine }; const page = {};
  const around = aroundPage(settings, page); assert.equal(around.webContents, page);
  for (const made of [around, aroundPage(settings)]) { assert.notEqual(made.webPreferences, mine); assert.deepEqual(made.webPreferences, mine); assert.equal(made.width, 5); }
  assert.equal('webContents' in aroundPage(settings), false); assert.equal('webContents' in settings, false);
  const { p, s } = setup(); const w = small(); s.open(w.spec); await tick();
  assert.notEqual(p.contents.answers[0].overrideBrowserWindowOptions.webPreferences, w.spec.webPreferences);
});

test('no pill at all, or switched off: a process of its own, at once', () => {
  const none = small(); new SmallWindowProcess(() => null, { enabled: true }).open(none.spec); assert.deepEqual(none.built, ['own process']);
  const { p, s } = setup({}, { enabled: false }); const off = small(); s.open(off.spec); assert.deepEqual(off.built, ['own process']); assert.equal(p.asked.length, 0);
});

test('clicked while the pill was being asked: the window built for the click stays the only one', async () => {
  const { p, s } = setup(); const w = small();
  const run = p.contents.executeJavaScript; p.contents.executeJavaScript = async (...a) => { await tick(5); return run(...a); };
  s.open(w.spec); w.spec.build(); // the click
  await tick(80); assert.deepEqual(w.built, ['own process']); assert.equal(p.contents.pages.length, 0, 'no page is opened for nobody');
});

test('no longer wanted: nothing is asked and nothing is built', async () => {
  const { p, s } = setup(); const w = small({ needed: () => false }); s.open(w.spec); await tick(60);
  assert.equal(p.asked.length, 0); assert.deepEqual(w.built, []);
});

test('a helper that fails around the page is asked again without one, and the page is closed', async () => {
  const { p, s } = setup(); let calls = 0; const w = small();
  w.spec.needed = () => true; w.spec.build = (page) => { calls++; if (page) throw new Error('no window'); w.built.push('own process'); return {}; };
  s.open(w.spec); await tick(80);
  assert.equal(calls, 2); assert.deepEqual(w.built, ['own process']); assert.equal(p.contents.pages[0].closed, true);
});

test('nobody else can use the door: another name, another address or another window is not answered', () => {
  const { p, s } = setup({ hangs: true }); s.open(small().spec);
  const name = /"([^"]*)"/.exec(p.asked[0].code)[1];
  assert.equal(s.answer({ id: 7 }, { url: 'about:blank', frameName: 'settings' }), null);
  assert.equal(s.answer({ id: 7 }, { url: 'https://example.test/', frameName: name }), null);
  assert.equal(s.answer({ id: 8 }, { url: 'about:blank', frameName: name }), null);
  assert.equal(s.answer({ id: 7 }, { url: 'about:blank', frameName: name }).action, 'allow');
  assert.equal(s.answer({ id: 7 }, { url: 'about:blank', frameName: name }), null, 'and only once');
});
