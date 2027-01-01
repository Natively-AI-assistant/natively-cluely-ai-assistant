import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The overlay, its pill and its button are not on screen until a meeting. On a
// first start their pages had the graphics process build two seconds of drawing
// programs in the middle of the launcher's intro (M4, 2026-12-28: 1 frame of the
// first 60 shown, on 3.3.3 as well).

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { OverlayPageLoads } = require(path.resolve(here, '../../../dist-electron/electron/utils/overlayPageLoads.js'));
const src = (f) => fs.readFileSync(path.resolve(here, '../..', f), 'utf8');

const pages = (t, ...args) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const loads = new OverlayPageLoads(...args), seen = [];
  for (const name of ['overlay', 'pill', 'toggle']) loads.add(() => seen.push(name));
  return { loads, seen, tick: (ms) => t.mock.timers.tick(ms) };
};

test('no page loads while the launcher is still coming in', (t) => {
  const { seen, tick } = pages(t, 200, 15_000);
  tick(14_999);
  assert.deepEqual(seen, []);
});

test('once the launcher stands they load one after another', (t) => {
  const { loads, seen, tick } = pages(t, 200, 15_000);
  loads.release();
  tick(0);
  assert.deepEqual(seen, ['overlay']);
  tick(200);
  assert.deepEqual(seen, ['overlay', 'pill']);
  tick(200);
  assert.deepEqual(seen, ['overlay', 'pill', 'toggle']);
  loads.release();
  tick(20_000);
  assert.equal(seen.length, 3, 'each page once');
});

test('a meeting that starts earlier gets all three at once', (t) => {
  const { loads, seen, tick } = pages(t, 200, 15_000);
  loads.now();
  assert.deepEqual(seen, ['overlay', 'pill', 'toggle']);
  loads.release();
  tick(20_000);
  assert.equal(seen.length, 3);
});

test('a meeting that starts between two pages gets the rest at once', (t) => {
  const { loads, seen, tick } = pages(t, 200, 15_000);
  loads.release();
  tick(0);
  loads.now();
  assert.deepEqual(seen, ['overlay', 'pill', 'toggle']);
  tick(20_000);
  assert.equal(seen.length, 3);
});

test('a launcher that never reports still gets its overlay', (t) => {
  const { seen, tick } = pages(t, 200, 15_000);
  tick(15_000);
  for (const ms of [0, 200, 200]) tick(ms);
  assert.deepEqual(seen, ['overlay', 'pill', 'toggle']);
});

test('a page added after the start loads at once', (t) => {
  const { loads, seen } = pages(t, 200, 15_000);
  loads.now();
  loads.add(() => seen.push('again'));
  assert.equal(seen.at(-1), 'again');
});

test('one page that cannot load does not keep the others back', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const loads = new OverlayPageLoads(200, 15_000), seen = [];
  loads.add(() => { throw new Error('gone'); });
  loads.add(() => seen.push('pill'));
  const { error } = console; console.error = () => {};
  try { loads.now(); } finally { console.error = error; }
  assert.deepEqual(seen, ['pill']);
});

// A start in the second after the landing: the permission warning went to a page that was not there, and was never said again.
const settled = async (p) => { let done = false; p.then(() => { done = true; }); for (let i = 0; i < 5; i++) await Promise.resolve(); return done; };
test('a meeting waits until the overlay listens, loads it at once, and never waits for ever', async (t) => {
  const { loads, seen, tick } = pages(t, 200, 15_000);
  const ready = loads.ready(1500);
  assert.deepEqual(seen, ['overlay', 'pill', 'toggle']); assert.equal(await settled(ready), false);
  loads.listens(); assert.equal(await settled(ready), true);
  assert.equal(await settled(loads.ready(1500)), true, 'from then on it costs nothing');
  const dead = new OverlayPageLoads(200, 15_000).ready(1500); tick(1499); assert.equal(await settled(dead), false); tick(1); assert.equal(await settled(dead), true);
  const gone = new OverlayPageLoads(200, 15_000), wait = gone.ready(1500); gone.dispose(); assert.equal(await settled(wait), true);
});
test('the meeting start waits before the first thing it says to the overlay; only the overlay says that it listens', () => {
  const main = src('main.ts'), at = main.indexOf('private async startMeetingTransition('), body = main.slice(at, main.indexOf('// PR #173: Reset audio recovery state', at) + 9000);
  const wait = body.indexOf('await this.windowHelper.overlayListens();');
  assert.ok(wait > 0 && wait < body.indexOf('this.sendSystemAudioPermissionDenied(') && wait < body.indexOf("setWindowMode('overlay'"));
  const ipc = src('ipcHandlers.ts'), on = ipc.slice(ipc.indexOf("safeOn('overlay:listens'"), ipc.indexOf("safeOn('overlay:listens'") + 420);
  assert.match(on, /event\.sender\.id !== overlay\.webContents\.id\) return;/);
  assert.match(src('preload.ts'), /notifyOverlayListens: \(\) => ipcRenderer\.send\('overlay:listens'\)/);
  assert.match(src('../src/components/NativelyInterface.tsx'), /useEffect\(\(\) => \{ window\.electronAPI\?\.notifyOverlayListens\?\.\(\); \}, \[\]\);/);
});

test('nothing loads into windows that were thrown away', (t) => {
  const { loads, seen, tick } = pages(t, 200, 15_000);
  loads.dispose();
  tick(20_000);
  loads.now();
  assert.deepEqual(seen, []);
});

test('the window helper: pages wait, a meeting and the end of the reveal let them go', () => {
  const helper = src('WindowHelper.ts');
  for (const page of ['${startUrl}?window=overlay`', '${startUrl}?window=${name}`']) {
    const at = helper.indexOf(page);
    assert.ok(at > 0, page);
    assert.match(helper.slice(at - 160, at), /this\.loadOverlayPage\(\(\) =>/, `${page} is loaded through the queue`);
  }
  const start = helper.indexOf('public switchToOverlay(');
  const body = helper.slice(start, helper.indexOf('ensure-expanded', start));
  assert.match(body, /this\.overlayPages\?\.now\(\)/, 'before the first message to the overlay');
  const create = helper.slice(helper.indexOf('public createWindow('), helper.indexOf('private attachRendererDiagnostics('));
  assert.match(create, /forMeeting\) this\.overlayPages\.now\(\)/);
  const ipc = src('ipcHandlers.ts');
  const reveal = ipc.slice(ipc.indexOf("safeOn('launcher:reveal-complete'"), ipc.indexOf("safeOn('interface-theme:set'"));
  assert.match(reveal, /launcherRevealed\(\)/);
  assert.ok(reveal.indexOf('launcherRevealed()') > reveal.indexOf('event.sender.id !== launcher.webContents.id'), 'only the launcher may say so');
});
