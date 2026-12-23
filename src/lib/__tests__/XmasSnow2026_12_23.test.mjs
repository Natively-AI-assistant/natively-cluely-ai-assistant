// The launcher's Christmas snow: tiles drawn once and slid by CSS, so nothing
// runs per frame. Pure; the same on macOS and Windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { snowTile } from '../xmasSnow.mjs';

const BASE = { width: 600, height: 200, count: 40, rMin: 1, rMax: 2.4, oMin: 0.3, oMax: 0.8, seed: 4 };
const svg = (url) => decodeURIComponent(url.slice('data:image/svg+xml,'.length));
const circles = (url) => [...svg(url).matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.]+)"/g)].map((m) => m.slice(1).map(Number));

test('a tile is a data URL and the same every time for one seed', () => {
  assert.ok(snowTile(BASE).startsWith('data:image/svg+xml,'));
  assert.equal(snowTile(BASE), snowTile({ ...BASE }));
  assert.notEqual(snowTile(BASE), snowTile({ ...BASE, seed: 5 }));
  assert.match(svg(snowTile(BASE)), /width="600" height="200"/);
});

test('the tile repeats without a seam: a flake over an edge is drawn again one tile away', () => {
  const all = circles(snowTile({ ...BASE, count: 400 }));
  let crossing = 0;
  for (const [x, y, r] of all) {
    for (const [dx, dy] of [[x < r ? 600 : x > 600 - r ? -600 : 0, 0], [0, y < r ? 200 : y > 200 - r ? -200 : 0]]) {
      if (!dx && !dy) continue;
      crossing += 1;
      assert.ok(all.some(([a, b]) => Math.abs(a - x - dx) < 0.11 && Math.abs(b - y - dy) < 0.11), `no twin for ${x},${y}`);
    }
  }
  assert.ok(crossing > 4, 'the sample must hold flakes on the edges');
});

test('opacity never passes 1, and a shadow adds one soft disc under each flake', () => {
  for (const [, o] of svg(snowTile({ ...BASE, oMin: 0.9, oMax: 1.8 })).matchAll(/fill-opacity="([\d.]+)"/g)) assert.ok(Number(o) <= 1, o);
  assert.equal(circles(snowTile({ ...BASE, shadow: true })).length, 2 * circles(snowTile(BASE)).length);
});
