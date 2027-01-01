// What one frame of the meeting window costs (2026-12-29).
//
// The card is the whole window and the window is transparent, so nothing of the
// page ever lies behind the card: a backdrop-filter on it blurs nothing (the
// desktop is not the page's to blur). It still made the graphics process draw
// the whole card again for every frame, whatever moved in it: with the live
// line's dot alone 29 % of a core on an M4, 14 % without the filter, and the
// picture is the same in every value in all four themes, dark and light.
//
// The dot at the end of the live words stands in the last 3 px of a line that
// fades out there: 2 to 5 % of it is left, and its pulse moved the picture by at
// most 3 of 255 levels. Nobody saw it, and it kept the window at 60 frames a
// second for as long as the other side spoke.
//
// The cascade is worked out here for the card's own classes; how it looks was
// compared in the running app on macOS. Same styles on Windows, not run there.
//
// Run: node --test src/components/__tests__/MeetingWindowFrameCost2026_12_29.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { build } from 'esbuild';
import { removeTreeWithLinks } from '../../../electron/services/__tests__/isolatedDistTree.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// The card as NativelyInterface renders it: its classes and data attributes.
const SHELL = read('src/components/NativelyInterface.tsx');
const cardTag = SHELL.slice(SHELL.indexOf('ref={shellRef}'), SHELL.indexOf('ref={shellRef}') + 700);
const CARD = {
  classes: new Set(/className=\{`([^`]+)`\}/.exec(cardTag)[1].replace(/\$\{[^}]*\}/g, '').split(/\s+/).filter(Boolean)),
  attrs: Object.fromEntries([...cardTag.matchAll(/(data-[\w-]+)=""/g)].map((m) => [m[1], ''])),
};
const SHEETS = ['src/index.css', 'src/overlayLavenderTheme.css'].map((f) => postcss.parse(read(f)));

/** Specificity of a compound such as `[data-theme='light']` or `.a.b` for this element, or null when it does not match. */
function match(compound, el) {
  let rest = compound; let points = 0;
  while (rest) {
    const m = /^(?:\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\])/.exec(rest);
    if (!m) return null; // pseudo-elements, states, tags: not the resting card
    const value = m[3] ?? m[4];
    if (m[1] ? !el.classes.has(m[1]) : !(m[2] in el.attrs) || (value !== undefined && el.attrs[m[2]] !== value)) return null;
    points += 1; rest = rest.slice(m[0].length);
  }
  return points;
}

/** The declaration that wins on the card, in this theme. Inline style counts as in a browser. */
function winner(prop, theme, light, inline) {
  const above = [{ classes: new Set(), attrs: { 'data-interface-theme': theme } }, { classes: new Set(['dark']), attrs: { 'data-theme': light ? 'light' : 'dark' } }];
  let best = inline === undefined ? null : { important: false, points: Infinity, value: inline };
  for (const sheet of SHEETS) sheet.walkDecls(prop, (d) => {
    if (d.parent.type !== 'rule' || d.parent.parent.type === 'atrule') return;
    for (const selector of d.parent.selectors) {
      const parts = selector.trim().split(/\s+/); let points = match(parts.pop(), CARD);
      if (points === null) continue;
      let i = 0; let ok = true;
      for (const part of parts.reverse()) { let p = null; while (i < above.length && p === null) p = match(part, above[i++]); if (p === null) { ok = false; break; } points += p; }
      if (!ok) continue;
      const now = { important: !!d.important, points, value: d.value };
      if (!best || (now.important !== best.important ? now.important : now.points >= best.points)) best = now;
    }
  });
  return best?.value;
}

const THEMES = ['default', 'liquid-glass', 'modern', 'lavender'];

test('the cascade worked out here sees the themes: the settings popup keeps its blur', () => {
  const card = CARD.classes; CARD.classes = new Set(['overlay-shell-surface']);
  try {
    assert.match(winner('backdrop-filter', 'liquid-glass', false, 'blur(14px)'), /25px/);
    assert.match(winner('backdrop-filter', 'default', true), /200%/);
    assert.match(winner('backdrop-filter', 'lavender', false), /190%/);
  } finally { CARD.classes = card; }
});

for (const theme of THEMES) for (const light of [false, true]) {
  test(`meeting card, ${theme}, ${light ? 'light' : 'dark'}: no blur of the nothing behind it`, () => {
    // The inline value is what overlayAppearance's shellStyle puts on the element.
    assert.equal(winner('backdrop-filter', theme, light, 'blur(14px) saturate(140%)'), 'none');
    assert.equal(winner('-webkit-backdrop-filter', theme, light, 'blur(14px) saturate(140%)'), 'none');
  });
  test(`meeting card, ${theme}, ${light ? 'light' : 'dark'}: still the ground the glass inside it is drawn against`, () => {
    // A backdrop-filter makes its element the backdrop root of what is inside.
    // Without that the small glass buttons would sample past the card.
    assert.equal(winner('will-change', theme, light), 'opacity');
  });
}

let line; let dir;
before(async () => {
  const out = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import RollingTranscript from './src/components/ui/RollingTranscript';
        export const html = (props) => renderToStaticMarkup(React.createElement(RollingTranscript, props));`,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react-dom'], logLevel: 'silent',
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-line-'));
  fs.writeFileSync(path.join(dir, 'line.cjs'), out.outputFiles[0].text);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  line = require(path.join(dir, 'line.cjs')).html;
});
after(() => removeTreeWithLinks(dir, ['node_modules']));

test('the live line: while the other side speaks nothing in it runs without end', () => {
  const speaking = line({ text: 'So tell me about a time' });
  assert.match(speaking, /So tell me about a time/);
  assert.doesNotMatch(speaking, /animate-/);
});

// The dot after the newest word was never seen (the line's fade left 2 to 5 % of it). Taken
// away by the owner on 29 December, and with it a render of the whole overlay at the start
// and at the end of every sentence, and a hop of the words by the dot's 11 px.
test('no speaking light: the words keep its 11 px, and no state of the overlay follows the speaker', () => {
  const speaking = line({ text: 'So tell me about a time' });
  assert.doesNotMatch(speaking, /speaking-light|emerald|rounded-full/);
  assert.match(speaking, /pr-\[11px\]/, 'the newest word stands where it stood beside the dot');
  const overlay = fs.readFileSync(path.join(ROOT, 'src/components/NativelyInterface.tsx'), 'utf8');
  assert.doesNotMatch(overlay, /InterviewerSpeaking|interviewerSpeakingRef/);
});
