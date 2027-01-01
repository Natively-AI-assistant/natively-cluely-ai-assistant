// The first start on a Mac: every kind of drawing is asked for in one picture under the
// resting logo (effectPalette.ts), and only then is the first screen drawn. What must hold:
// it happens once per computer, never on Windows, the screen behind it is not drawn in the
// meantime, and whatever goes wrong, the screen comes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PALETTE_DRAWN, PALETTE_TRIED, paletteFirst } from '../paletteFirst.ts';
import { drawnBefore } from '../drawnBefore.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));
function setUp({ mac = true, has = false, load } = {}) {
  const log = [], layer = { style: { opacity: '' } }, noted = [];
  let finish;
  const drawPalette = (_pictures, done) => { log.push(`palette, screen at ${layer.style.opacity || 1}`); finish = done; return () => log.push('palette called off'); };
  const cancel = paletteFirst(() => { log.push(`screen at ${layer.style.opacity || 1}`); return () => log.push('screen called off'); }, {
    mac, drawn: { has: (k) => has && k === PALETTE_DRAWN, add: (...a) => noted.push(a) }, layer, pictures: {}, load: load ?? (async () => ({ drawPalette })),
  });
  return { log, layer, noted, cancel, finish: (whole) => finish(whole) };
}

test('on a Mac that has not drawn it yet the palette comes first, with the screen unseen', async () => {
  const s = setUp();
  await tick();
  assert.deepEqual(s.log, ['palette, screen at 0']);
  s.finish(true);
  assert.deepEqual(s.log, ['palette, screen at 0', 'screen at 1']);
  assert.deepEqual(s.noted, [[PALETTE_DRAWN, true]]);
});

test('drawn before, or on Windows, the screen is drawn at once and nothing is loaded', () => {
  for (const o of [{ has: true }, { mac: false }]) {
    let loaded = false;
    const s = setUp({ ...o, load: async () => { loaded = true; } });
    assert.deepEqual(s.log, ['screen at 1']);
    assert.equal(loaded, false);
    s.cancel();
    assert.deepEqual(s.log.slice(1), ['screen called off']);
  }
});

test('cut short, it is tried again at the next start', async () => {
  const s = setUp();
  await tick();
  s.finish(false);
  assert.deepEqual(s.noted, [[PALETTE_DRAWN, false], [PALETTE_TRIED, true]]);
  assert.equal(s.log.at(-1), 'screen at 1');
});

// A Mac without graphics acceleration never has quick frames, so there the palette never counts as drawn.
test('cut short a second time, it is left at that: no start after it rests on the logo', async () => {
  let kept = null, draws = 0;
  const start = async () => {
    const drawn = drawnBefore({ keeps: true, storage: { getItem: () => kept, setItem: (_k, v) => { kept = v; } }, stamp: Promise.resolve('this Mac') });
    await tick();
    paletteFirst(() => () => {}, { mac: true, drawn, layer: { style: {} }, pictures: {}, load: async () => ({ drawPalette: (_p, done) => { draws++; done(false); return () => {}; } }) });
    await tick();
  };
  for (let i = 0; i < 4; i++) await start();
  assert.equal(draws, 2);
});

test('the time the palette takes is not taken from what the launcher may take', () => {
  const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  assert.match(app, /const drawScreen = \(\) => \{\n\s*const from = performance\.now\(\);/);
  assert.equal(app.split('SCREEN_BUSY_CAP_MS - (performance.now() - from)').length, 2);
});

test('a palette that cannot be loaded or drawn does not keep the screen away', async () => {
  for (const load of [async () => { throw new Error('no file'); }, async () => ({ drawPalette() { throw new Error('no canvas'); } })]) {
    const s = setUp({ load });
    await tick();
    assert.deepEqual(s.log, ['screen at 1']);
    assert.deepEqual(s.noted, []);
  }
});

test('called off, it neither draws nor leaves the screen unseen', async () => {
  const early = setUp();
  early.cancel();
  await tick();
  assert.deepEqual(early.log, []);
  assert.equal(early.layer.style.opacity, '');
  const late = setUp();
  await tick();
  late.cancel();
  assert.deepEqual(late.log, ['palette, screen at 0', 'palette called off']);
  assert.equal(late.layer.style.opacity, '');
  const after = setUp();
  await tick();
  after.finish(true);
  after.cancel();
  assert.equal(after.log.at(-1), 'screen called off');
});

test('App draws it before the first screen, whichever that is, and later starts do not even load it', () => {
  const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const drawn = app.slice(app.indexOf('const [drawnScreen, setDrawnScreen]'), app.indexOf('const shownScreen = drawnScreen;'));
  assert.match(drawn, /return paletteFirst\(drawScreen, \{/);
  assert.match(drawn, /load: \(\) => import\('\.\/lib\/effectPalette'\)/);
  assert.doesNotMatch(app, /from ["'][^"']*effectPalette["']/);
  // the welcome is drawn under the splash as well, in a layer of its own
  assert.match(drawn, /layer: screen === 'main' \? launcherLayerRef\.current : welcomeDrawnRef\.current/);
  assert.match(app, /<div key="welcome-drawn" ref=\{welcomeDrawnRef\}/);
});
