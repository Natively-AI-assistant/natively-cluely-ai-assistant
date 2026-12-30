// The effect palette: every kind of drawing Natively uses, in one unseen picture (2026-12-29).
//
// The first start on a Mac builds 154 drawing programs, 110 ms each, nearly one after the other:
// 5.2 s in which nothing on the screen moves. Asked for in one go they are built nine at a time.
// What the palette leaves out is built when it is needed, and stops whatever moves then. So these
// tests read the interface itself: an effect that is new there has to come into the palette.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as effectPalette from '../effectPalette.ts';
import { SCREEN_SETTLE_MS } from '../whenDrawn.ts';
const { paletteMarkup, PALETTE_BLURS, SHEET_PX, blurKernel } = effectPalette;

const ROOT = path.resolve(import.meta.dirname, '../../..');
const files = [];
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (!/^(__tests__|dev|node_modules)$/.test(e.name)) walk(p); } else if (/\.(css|tsx?)$/.test(e.name) && !/effectPalette\.ts$/.test(e.name)) files.push(p); } };
walk(path.join(ROOT, 'src')); if (fs.existsSync(path.join(ROOT, 'premium/src'))) walk(path.join(ROOT, 'premium/src'));
const ui = files.map((f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
const all = (re) => new Set([...ui.matchAll(re)].map((m) => m[1]));
const markup = paletteMarkup({ photo: 'photo.jpg', picture: 'picture.png', film: 'film.webm' });
const source = fs.readFileSync(path.resolve(import.meta.dirname, '../effectPalette.ts'), 'utf8');

test('every blend mode of the interface is in the palette', () => {
  const used = all(/mix-?[bB]lend-?[mM]ode:\s*['"]?([a-z-]+)/g); used.delete('normal'); used.delete('var');
  assert.ok(used.size > 0, 'the search finds them');
  for (const mode of used) assert.match(markup, new RegExp(`mix-blend-mode:${mode}`), `mix-blend-mode ${mode} is not in the palette`);
});

// Colour filters (brightness, saturate, invert ...) are all one program: a table of numbers.
test('every filter function of the interface is in the palette', () => {
  const used = all(/\b(blur|brightness|saturate|contrast|hue-rotate|drop-shadow|grayscale|invert|sepia|url)\((?=[\d.v$#])/g);
  assert.ok(used.has('blur') && used.has('saturate'));
  const COLOUR = new Set(['brightness', 'saturate', 'contrast', 'hue-rotate', 'grayscale', 'invert', 'sepia']);
  for (const fn of used) assert.ok([...COLOUR].includes(fn) ? /[^-]filter:(brightness|saturate)\(/.test(markup) && /backdrop-filter:blur\([^)]*\) saturate\(/.test(markup) : markup.includes(`${fn}(`), `${fn}() is not in the palette`);
});

test('every size of blur is drawn by a program the palette has asked for, at both display scales', () => {
  const sizes = [...all(/\bblur\((\d+(?:\.\d+)?)px\)/g)].map(Number).filter((n) => n > 0);
  assert.ok(sizes.length > 10);
  for (const scale of [1, 2]) {
    const have = new Set(PALETTE_BLURS.map((px) => blurKernel(px * scale)));
    for (const px of sizes) assert.ok(have.has(blurKernel(px * scale)), `blur(${px}px) at ${scale}x needs ${blurKernel(px * scale)}`);
  }
});

test('masks: every way of putting two together', () => {
  const used = all(/mask-?[cC]omposite:\s*['"]?(exclude|intersect|subtract|add)/g);
  for (const how of used) assert.match(markup, new RegExp(`mask-composite:${how}`), how);
});

test('nobody can reach it, and it holds no words to be read out', () => {
  assert.match(markup, /^<div [^>]*aria-hidden="true"[^>]*inert/);
  assert.match(markup, /pointer-events:none/);
});

// Chromium cuts a page into pieces a quarter of the window high, and waits at the end of each.
test('each sheet is drawn in one piece, on a 2x display and in the smallest launcher', () => {
  const cells = [...markup.matchAll(/position:absolute;left:([\d.]+)px;top:([\d.]+)px;width:([\d.]+)px;height:([\d.]+)px/g)].map((m) => m.slice(1).map(Number));
  assert.ok(cells.length > 100, `${cells.length} cells`);
  for (const [left, top, w, h] of cells) { assert.ok(left + w <= SHEET_PX.width, 'outside, so never drawn'); assert.ok(top + h <= SHEET_PX.height, `a cell ends at ${top + h}`); }
  assert.ok(SHEET_PX.height * 2 <= 512 && SHEET_PX.width * 2 <= 1024, 'more than one piece');
});

// Found on 29 Dec in the first meeting and the first popups: each of these stopped the screen for 0.1 to 0.2 s.
// With a curve anywhere in it a canvas is drawn with four samples, and the photo of a card by another program.
test('a card is drawn into a canvas both ways: without a curve, and with a large one', () => {
  const canvases = [...markup.matchAll(/<canvas layoutsubtree[^>]*>([\s\S]*?)<\/canvas>/g)].map((m) => m[1]);
  assert.equal(canvases.length, 2);
  const [flat, curved] = canvases;
  assert.match(flat, /<img src="photo\.jpg"[^>]*border-radius/, 'a photo cut to round corners');
  assert.match(curved, /border-radius:6px;background:url\(photo\.jpg\)/, 'and one that fills them, which is another program');
  assert.doesNotMatch(flat, /<path|<svg/, 'one of them has no curve at all');
  for (const how of ['exclude', 'intersect']) assert.match(flat, new RegExp(`mask-composite:${how}`), `the rim of a card: ${how}`);
  assert.ok((curved.match(/q3\.3/g) ?? []).length > 30, 'the other has one that is always filled with four samples');
  assert.match(curved, /<svg style="position:absolute;inset:0" width="100%" height="100%"/, 'as large as the sheet: a small one is filled another way');
});

test('a filtered layer is also drawn while it shrinks and while it fades', () => {
  const layers = [...markup.matchAll(/will-change:transform;([^"]*)"/g)].map((m) => m[1]);
  const has = (...parts) => layers.some((s) => parts.every((p) => s.includes(p)));
  assert.ok(has('scale(.97)', 'drop-shadow('), 'a hard shadow, shrinking');
  assert.ok(has('scale(.97)', 'saturate(', 'brightness('), 'a switched-off button, shrinking');
  assert.ok(has('opacity:.5', 'saturate(', 'brightness('), 'a switched-off button, fading');
});

test('a half transparent group in a round clip, and in two, also over what is there already', () => {
  const group = 'border-radius:5px;overflow:hidden;opacity:.6"';
  assert.ok(markup.split(group).length - 1 >= 3, 'in one clip and in two, with one sample and with four');
  assert.match(markup, /overflow:hidden"><i style="inset:2px -4px"><i style="border-radius:5px;overflow:hidden"><i style="inset:-4px"><i style="border-radius:5px;overflow:hidden;opacity:\.6"/);
});

test('grey noise, a half transparent drawing in round corners, and a wide soft shadow of a nearly square box', () => {
  assert.match(markup, /feColorMatrix/);
  assert.match(markup, /background:url\('data:image\/svg\+xml[^"]*center\/cover;opacity:\.5/);
  assert.match(markup, /width:100px;height:60px"><i style="border-radius:2px;box-shadow:0 4px 12px/);
});

// A long layer is cut into pieces: its first piece is full, and a full picture is read by a simpler program.
test('long layers whose first piece is full, a fading shadow at the edge of a round clip, a fading glass pane', () => {
  for (const what of ['mask-image:', 'filter:saturate(']) assert.ok(markup.split('inset:0 0 -700px 0;').slice(1).some((s) => s.slice(0, 90).includes(what)), what);
  assert.match(markup, /border-radius:5px;overflow:hidden"><div style="[^"]*inset:2px -5px;opacity:\.5;filter:drop-shadow\(/);
  assert.match(markup, /transform:scale\(\.97\);opacity:\.5"><div style="[^"]*backdrop-filter:/);
  assert.match(markup, /box-shadow:inset 0 2px 60px/, 'an inner shadow wider than its box');
});

// The first Unlock Pro window left out 22 frames: its band is masked, noisy and lies between two pixels.
test('a masked band with noise on it, between two pixels and turned', () => {
  for (const how of ['translate\\(\\.3px,\\.4px\\)', 'rotate\\(3deg\\)']) assert.match(markup, new RegExp(`transform:${how};overflow:hidden;background:linear-gradient[^"]*mask-image:[^"]*"><i style="background:url\\([^"]*mix-blend-mode:overlay`), how);
  assert.match(markup, /<img src="picture\.png" width="60" height="30" style="transform:translate\(\.3px,\.4px\)"/);
  assert.match(markup, /overflow:hidden"><div style="[^"]*opacity:\.5;background:#345;filter:drop-shadow\(/, 'a card with a shadow that fades in a round clip of its own size');
});

// The glow under the pointer in every glass button (.lg-lens): eight frames at the first one touched.
test('a glow that fades inside a pill of glass', () => {
  assert.match(markup, /overflow:hidden;backdrop-filter:blur\([^"]*"><i style="will-change:opacity;opacity:\.5;border-radius:inherit;background:radial-gradient/);
});

// Every card, guide step, the notepad, a past meeting and the light theme, each opened once on an empty store: 87 frames.
test('refracting glass: three bent channels put together again, with its map set once it is on the page', () => {
  assert.match(markup, /<filter id="fx-bend"[^>]*><feImage[^>]*result="map"[^>]*><\/feImage>(<feDisplacementMap [^>]*><\/feDisplacementMap><feColorMatrix [^>]*><\/feColorMatrix>){3}<feBlend [^>]*><\/feBlend><feBlend [^>]*><\/feBlend><feGaussianBlur /);
  assert.match(markup, /backdrop-filter:url\(#fx-bend\) saturate/);
  assert.match(markup, /<svg style="position:absolute;inset:0;width:100%;height:100%;opacity:0"><filter id="fx-bend"/, 'the map takes its size from this drawing: at no size it is empty and nothing is bent');
  assert.equal(markup.match(/backdrop-filter:url\(#fx-bend\)/g).length, 2, 'at rest, and a little smaller as a page comes in');
  assert.match(source, /querySelector\('feImage'\)\?\.setAttribute\('href', BEND_MAP\)/, 'a map that is there from the start is never drawn');
});

test('small blurs and shadows in a box that is squeezed one way, as a card is while it pours', () => {
  assert.match(markup, /transform:scale\(1,\.6\);filter:blur\(\.25px\)/);
  assert.match(markup, /transform:scale\(1,\.6\)"><i style="border-radius:50%;box-shadow:0 1px \.5px/);
});

test('hairline inner shadows of a tiny box, a light layer, a filter in a filter, a photo between two pixels', () => {
  for (const part of ['inset 0 0 .5px #000', 'inset 0 0 .15px #000', 'mix-blend-mode:plus-lighter', 'filter:brightness(1.1) blur(3px)', 'width="16" height="8" style="transform:translate(.3px,.4px)"']) assert.ok(markup.includes(part), part);
});

test('drawn over what is there: a faint spot in a round clip, a photo in round corners, a drawing in gradients, text in a round clip', () => {
  const twice = markup.slice(markup.indexOf('fx-touch'), markup.indexOf('contain:strict', markup.indexOf('fx-touch')));
  assert.match(twice, /overflow:hidden"><i style="inset:3px -6px -6px 3px;border-radius:50%;opacity:\.5;background:radial-gradient/);
  assert.match(twice, /border-radius:5px;background:url\(photo\.jpg\)/);
  assert.match(twice, /<path d="M2 2L18 3L12 10Z" fill="url\(#fx-l\)"\/><path [^>]*stroke="url\(#fx-l\)"/);
  assert.match(twice, /overflow:hidden"><b style="color:#89a;position:absolute;left:-3px/);
});

test('on a canvas: light added to light in a spot, in a circle and along a line, and a photo in a round clip', () => {
  const light = source.slice(source.indexOf("x.globalCompositeOperation = 'lighter'"), source.indexOf("x.globalCompositeOperation = 'source-over'"));
  for (const part of ['x.fillStyle = spot', 'x.fillRect(', 'x.stroke()']) assert.ok(light.includes(part), part);
  assert.match(markup, /border-radius:6px;overflow:hidden"><b style="position:absolute;inset:3px -6px -6px 3px;border-radius:4px;background:url\(photo\.jpg\)/, 'cut by the frame on two sides only: a photo that covers its frame is drawn as the frame, by another program');
});

// The sale card's button: the rim's mask runs in up to four colours, which is a program of its own (the eight coloured one was there).
test('rims cut out of a square box by a short gradient', () => {
  for (const how of ['exclude', 'intersect']) assert.match(markup, new RegExp(`<i style="background:#456;padding:1px;mask:linear-gradient\\(90deg,#\\w{3},#\\w{3}\\),linear-gradient\\(#000 0 0\\) content-box;mask-composite:${how}"></i>`), how);
});

// The filling picture of the update card (29 Dec, in the app).
test('a gradient cut by a round frame on two sides only', () => {
  assert.match(markup, /<i style="border-radius:5px;overflow:hidden"><i style="background:linear-gradient\(90deg,#345,#89a\);inset:3px -6px -6px 3px;"><\/i><\/i>/);
});

// Light theme (29 Dec, in the app): the first plans card and the second look at Modes stopped for 143 and 128 ms. Both draw a card into
// its canvas, where colours are not converted: the same gradients take other programs there than on the page.
test('light theme: a long gradient cuts a rim, and a gradient is cut by a round frame, in the canvases as well', () => {
  const [plain, curvedOne] = markup.split('<canvas layoutsubtree').slice(1);
  for (const how of ['exclude', 'intersect']) for (const colours of [2, 6]) assert.match(plain, new RegExp(`mask:linear-gradient\\(90deg(,#\\w{3}( \\d+%)?){${colours}}\\),linear-gradient\\(#000 0 0\\) content-box;mask-composite:${how}`), `${how}, ${colours} colours`);
  assert.match(curvedOne, /overflow:hidden"><b style="position:absolute;inset:3px -6px -6px 3px;background:linear-gradient\(90deg,#345,#89a\)"/);
});

test('light theme: with four samples, a gradient cut by a round frame', () => {
  const sheets = markup.split('contain:strict;will-change:transform;">'), four = sheets.find((x) => x.includes('rotate(3deg);overflow:hidden;background:linear-gradient') && x.includes('id="fx-l"'));
  assert.ok(four, 'the sheet with the curves');
  assert.match(four, /<i style="border-radius:5px;overflow:hidden"><i style="background:linear-gradient\(90deg,#345,#89a\);inset:3px -6px -6px 3px;"><\/i><\/i>/);
});

// Max and Ultra (29 Dec, in the app): the strips of its picture are canvases, and behind the hole they are drawn through first (cardUnseen.ts)
// the edge of one is cut off between two pixels. 143 ms without a new frame, with the card asked for and nothing to see.
test('the cut edge of a strip of a card: a canvas of its own, turned, with something drawn in it', () => {
  const strip = /<div style="[^"]*will-change:transform;transform:rotate\(3deg\);[^"]*"><canvas class="fx-strip" width="(\d+)" height="(\d+)"/.exec(markup);
  assert.ok(strip, 'a turned layer with a canvas in it');
  assert.ok(strip[1] * strip[2] > 16_384, 'a smaller one gets no picture of its own on the screen');
  const drawn = [], context = (name) => new Proxy({ canvas: {} }, { get: (t, k) => t[k] ?? ((...a) => { drawn.push(name + '.' + String(k)); return { addColorStop() {} }; }), set: () => true });
  const canvases = ['plain', 'curved'].map((n) => ({ getContext: () => context(n) })), cut = { width: 1200, height: 20, getContext: () => context('strip') };
  const part = { style: {} }, sheet = { querySelector: (q) => (q === '.fx-strip' ? cut : q === 'feImage' ? null : part), querySelectorAll: (q) => (/canvas/.test(q) ? (/not\(\.fx-strip\)/.test(q) ? canvases : [cut, ...canvases]) : []) };
  const before = [globalThis.document, globalThis.Path2D];
  Object.assign(globalThis, { document: { createElement: () => ({ firstElementChild: sheet }), body: { append() {} } }, Path2D: class {} });
  try { effectPalette.putUpPalette({ photo: '', picture: '' }).touch(); } finally { [globalThis.document, globalThis.Path2D] = before; }
  assert.ok(drawn.includes('strip.fillRect'), 'an empty canvas is not put on the screen');
  assert.ok(drawn.includes('plain.arc') && drawn.includes('curved.quadraticCurveTo'), 'and the two others are still drawn, each as before');
});

// Settings, light theme (29 Dec, in the app): the last step of a tab that slides in stands less than a thousandth of a pixel from its place.
// Too little for a smoothed edge, too much for the plain program: 120 ms at the end of the slide, when a frame happens to fall there.
test('the last step of a slide, inside a round frame in a round frame', () => {
  const steps = [...markup.matchAll(/border-radius:5px;overflow:hidden;inset:2px;"><div style="[^"]*inset:5px 0 0 0;transform:translateY\((-?[\d.]+)px\)/g)].map((m) => +m[1]);
  assert.ok(steps.length >= 2 && steps.every((y) => y !== 0 && Math.abs(y) * 2 < 1 / 1024), `${steps}`);
  assert.match(markup, /inset:2px;transform:translateY\(0\.0002px\);opacity:\.5/, 'and the same while it fades');
});

// The plans' backdrop is WebGL: its shader is built once per Mac as well, 187 ms at the click on Unlock Pro.
test('when all of it is drawn the glass of the plans is drawn too, before the first screen; cut short, it is not', () => {
  for (const whole of [true, false]) {
    const log = [], part = { style: {} }, sheet = { querySelector: () => part, querySelectorAll: () => [], remove: () => log.push('taken away') };
    const before = [globalThis.document, globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame];
    Object.assign(globalThis, { document: { createElement: () => ({ firstElementChild: sheet }), body: { append() {} } }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
    try {
      effectPalette.drawPalette({ photo: '', picture: '' }, (w) => log.push(`done ${w}`), { drawn: (cb) => { cb(whole); return () => {}; }, glass: () => log.push('glass') });
    } finally { [globalThis.document, globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = before; }
    assert.deepEqual(log, whole ? ['taken away', 'glass', 'done true'] : ['taken away', 'done false']);
  }
});

// By a clock it went back and forth twelve times while the first sheet was being built, and stood at the colour
// that was drawn already when frames came again: eighteen programs were left for the first meeting (29 Dec, in the app).
test('what is drawn once more changes with the frames, so that each change is drawn', () => {
  const waiting = []; let touched = 0;
  globalThis.requestAnimationFrame = (f) => waiting.push(f); globalThis.cancelAnimationFrame = () => { waiting.length = 0; };
  const stop = effectPalette.touchByFrames(() => { touched++; });
  assert.equal(touched, 0, 'nothing while the graphics process stands still, however long that takes');
  const frames = (n) => { while (n-- > 0) waiting.splice(0).forEach((f) => f(0)); };
  frames(Math.floor(SCREEN_SETTLE_MS / (1000 / 60)) - 1);
  assert.ok(touched >= 2, `in the calm that ends the wait both canvases have been drawn again (${touched})`);
  const before = touched; stop(); frames(60);
  assert.equal(touched, before);
  delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame;
});

// Search, the two chats and a past meeting, on an empty program store: each of these stopped the
// launcher for 0.08 to 0.21 s the first time (29 Dec). None was found by the tests above, because
// what counts is not the effect but what lies around it and that it moves.
test('the search field: its results fade in, its rows grow, its shadow goes', () => {
  const layers = [...markup.matchAll(/will-change:transform;([^"]*)"/g)].map((m) => m[1]);
  assert.ok(layers.some((s) => /translateY\(-0\.0002px\);opacity:\.5/.test(s) && /inset:5px 0 0 0/.test(s)), 'the last step of a slide that fades, in two round frames');
  assert.match(markup, /border-radius:5px;overflow:hidden;"><div style="position:absolute;inset:0;will-change:transform;transform:scale\(\.97\);[^"]*"><i style="background:#456"><\/i>/, 'a plain row in a round frame, growing');
  assert.match(markup, /border-radius:3px;background:#456;box-shadow:0 \.2px \.5px #000/, 'a shadow that is nearly gone');
  assert.match(markup, /overflow:hidden"><i style="border-radius:5px;background:linear-gradient\(90deg,#345,#89a\);inset:3px -6px -6px 3px;/, 'a round gradient in a round frame');
});

test('a glow that fades in a round frame while the page around it slides', () => {
  assert.match(markup, /overflow:hidden"><div style="[^"]*rotate\(3deg\);opacity:\.5;filter:blur\(1px\)/);
});

// Blocks that sharpen while they arrive (a meeting's notes, banners): one frame in the last thousandth of
// a pixel, not yet opaque, needs a program of its own. 131 ms, in every second run (29 Dec).
test('the last step of a block that sharpens as it arrives, and the one before', () => {
  for (const y of ['0.001', '0.1']) assert.match(markup, new RegExp(`opacity:\\.5;transform:translateY\\(${y}px\\);filter:blur\\(\\.005px\\)`), `${y} px from its place`);
});

// Found on 29 Dec on the first visit to Setup & Help (22 pictures missed) and to Connectors (9).
test('a film: in a round frame, over its corner, and clear of any, each full and half transparent', () => {
  const films = [...markup.matchAll(/<video [^>]*src="film\.webm"[^>]*>/g)].map((m) => m[0]);
  assert.equal(films.length, 3);
  const own = markup.split(/(?=<(?:div|canvas)[^>]*contain:strict)/).at(-1);
  assert.equal((own.match(/<video/g) ?? []).length, 3, 'last, over the rest: a film that is covered is not drawn');
  assert.match(own, /^<div style="[^"]*opacity:\.99"/, 'put together on its own: outside of that a full film is drawn by no program');
  for (const film of films) { assert.match(film, /preload="auto"/); assert.match(film, /muted/); assert.doesNotMatch(film, /autoplay/); }
  assert.match(source, /for \(const film of palette\.querySelectorAll\('video'\)\) film\.style\.opacity = turn \? '\.5' : '1';/);
  assert.match(source, /film\.removeAttribute\('src'\); film\.load\(\);/, 'its decoder goes with it');
  assert.match(fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8'), /film: paletteFilm/);
  assert.doesNotMatch(paletteMarkup({ photo: 'photo.jpg', picture: 'picture.png' }), /<video/, 'without one it is left out');
});

test('a logo with long gradients: up to 8 stops in a round shape, and more than that in one with a dent', () => {
  const stops = Object.fromEntries([...markup.matchAll(/<linearGradient id="(fx-\w)">(.*?)<\/linearGradient>/g)].map(([, id, inside]) => [id, inside.match(/<stop/g).length]));
  assert.ok(stops['fx-m'] > 4 && stops['fx-m'] <= 8 && stops['fx-w'] > 8, JSON.stringify(stops));
  assert.equal([...markup.matchAll(/<svg width="14" height="14"[^>]*><path fill="url\(#fx-m\)" [^>]*\/><path fill="url\(#fx-w\)" [^>]*\/><\/svg>/g)].length, 3, 'drawn first, drawn once more, and in the picture of a card');
});
