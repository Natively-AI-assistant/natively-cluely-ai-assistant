// The dots and the grid on the plan cards creep one cell for as long as Settings > Plans is open. They moved by
// background-position, which no layer can do: the page was painted anew 60 times a second (23 % of a core on an M4, 7 % without).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (f) => fs.readFileSync(path.resolve(import.meta.dirname, '..', f), 'utf8');
const css = read('settings/apiTier.css'), tsx = read('settings/NativelyApiSettings.tsx');
const keyframes = [...css.matchAll(/@keyframes ([\w-]+) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(([, name, body]) => ({ name, body }));

test('nothing on the plan cards moves by a property that has to be painted', () => {
  assert.ok(keyframes.length > 5);
  for (const { name, body } of keyframes) {
    const moved = [...body.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
    assert.deepEqual(moved.filter((p) => !['transform', 'translate', 'rotate', 'scale', 'opacity'].includes(p)), [], name);
  }
});

test('the pattern creeps one cell under a fade that stands still', () => {
  assert.match(css, /@keyframes api-tier-creep \{ to \{ transform: translate3d\(var\(--motif-cell\), var\(--motif-cell\), 0\); \} \}/);
  const layer = /\.api-tier-motif\[data-creeps\]::before \{([^}]*)\}/.exec(css)?.[1] ?? '';
  // one cell more at the top and left, so that nothing is bare there at the end of a turn, and the first cell where it was
  assert.match(layer, /inset: calc\(-1 \* var\(--motif-cell\)\) 0 0 calc\(-1 \* var\(--motif-cell\)\);/);
  assert.match(layer, /background-image: var\(--motif\);\s*background-size: var\(--motif-cell\) var\(--motif-cell\);/, 'the grid is two pictures: in the shorthand only the last would get the size');
  assert.match(css, /\.api-tier-motif\[data-creeps\] \{ overflow: hidden; \}/);
});

test('dots in 4 s over 11 px and grid in 6 s over 20 px, as before', () => {
  assert.match(css, /\[data-pattern='dots'\] \.api-tier-motif:nth-of-type\(1\)::before \{ animation: api-tier-creep 4s linear infinite; \}/);
  assert.match(css, /\[data-pattern='grid'\] \.api-tier-motif:nth-of-type\(1\)::before \{ animation: api-tier-creep 6s linear infinite; \}/);
  assert.match(tsx, /'--motif': 'radial-gradient\(var\(--tier-dot\) 1px, transparent 1px\)', '--motif-cell': '11px'/);
  assert.match(tsx, /'--motif-cell': '20px'/);
  assert.match(tsx, /data-creeps=\{'--motif' in style \? '' : undefined\}/);
});

test('it stands still for whoever asked for less motion', () => {
  const quiet = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(quiet, /\.api-tier-motif::before/);
});
