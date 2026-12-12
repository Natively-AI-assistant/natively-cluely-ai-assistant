// Source wiring: an answer that ended inside a Mermaid block draws the part
// that arrived (labelled partial) instead of a dead "cut off" card; a drawing
// over the SVG size ceiling says "too large", not "not safe".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const card = readFileSync(path.join(here, '..', 'diagram', 'DiagramArtifact.tsx'), 'utf8');
const renderer = readFileSync(path.join(here, '..', '..', 'lib', 'diagram', 'mermaidRenderer.ts'), 'utf8');

test('the card salvages only a Mermaid block whose answer has ended', () => {
  assert.match(card, /const salvaging = kind === 'mermaid' && !complete && !streaming;/);
  assert.match(card, /import \{ truncatedMermaidCandidates \} from '\.\.\/\.\.\/lib\/diagram\/diagramSalvage\.mjs';/);
});

test('the draw effect runs for a salvaged block and re-runs when salvaging flips', () => {
  assert.match(card, /if \(!colors \|\| \(!complete && !salvaging\) \|\| tab !== 'diagram'\)/);
  assert.match(card, /\}, \[effectiveSource, complete, salvaging, tab, colorsKey, turnId, kind\]\);/);
});

test('candidates are drawn most complete first; the first that draws wins and is marked partial', () => {
  const i = card.indexOf('if (salvaging) {');
  assert.ok(i > 0);
  const block = card.slice(i, i + 1800);
  assert.match(block, /for \(const candidate of candidates\)/);
  assert.match(block, /await renderDiagram\(candidate, colors\)/);
  assert.match(block, /partial: true/);
  // Stale work never lands on a card that moved on.
  assert.match(block, /renderToken\.current !== token/);
  // Nothing drawable: the old readable fallback, never a spinner, never a repair.
  assert.match(block, /stage: 'cut-off'/);
  assert.match(block, /repairTried: true/);
});

test('a partial drawing carries a note saying so, under the drawing', () => {
  assert.match(card, /The answer ended before this diagram was finished, so this shows the part that arrived\./);
  assert.match(card, /data-diagram-partial=\{partial \? 'true' : undefined\}/);
});

test('a chart or notation block that was cut off still reports cut-off', () => {
  assert.match(card, /cutOff && !\(salvaging && \(state\.status === 'ready' \|\| state\.status === 'rendering' \|\| state\.status === 'idle'\)\) \? 'cut-off'/);
});

test('an oversized drawing is reported as too large, not as unsafe', () => {
  assert.match(renderer, /if \(isDiagramSvgTooLarge\(svg\)\) return \{ ok: false, reason: 'drawing is too large', tooLarge: true \};/);
  assert.match(renderer, /if \(safe\.tooLarge\) return \{ ok: false, stage: 'output', code: 'too_large', message: 'This diagram is too large to draw here\.'/);
});

test("Mermaid's own limits sit above the policy's, so the policy is what refuses", async () => {
  const { DIAGRAM_LIMITS } = await import('../../lib/diagram/diagramPolicy.mjs');
  const text = Number(/maxTextSize: (\d+)/.exec(renderer)[1]);
  const edges = Number(/maxEdges: (\d+),/.exec(renderer)[1]);
  assert.ok(text > DIAGRAM_LIMITS.maxSourceChars, `maxTextSize ${text} <= policy ${DIAGRAM_LIMITS.maxSourceChars}`);
  assert.ok(edges > DIAGRAM_LIMITS.maxEdges, `maxEdges ${edges} <= policy ${DIAGRAM_LIMITS.maxEdges}`);
});
