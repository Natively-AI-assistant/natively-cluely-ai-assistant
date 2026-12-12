// An answer that ended inside a Mermaid block: which versions of the arrived
// text the card tries to draw (most complete first), never inventing content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { truncatedMermaidCandidates, SALVAGE_LIMITS } from '../diagramSalvage.mjs';
import { checkDiagramSource } from '../diagramPolicy.mjs';

test('a block that only lost its closing fence is tried as written first', () => {
  const src = 'flowchart LR\n  a["Client"] --> b["Gateway"]\n  b --> c["Doc Service"]';
  const c = truncatedMermaidCandidates(src);
  assert.equal(c[0], src);
});

test('a half-written last line is dropped in the next candidate', () => {
  const src = 'flowchart LR\n  a["Client"] --> b["Gateway"]\n  b --> c["Doc Ser';
  const c = truncatedMermaidCandidates(src);
  assert.equal(c[0], src);
  assert.equal(c[1], 'flowchart LR\n  a["Client"] --> b["Gateway"]');
});

test('an open subgraph is closed with end, never left dangling', () => {
  const src = 'flowchart TB\n  subgraph Region["EU"]\n    gw["Gateway"] --> svc["Service"]\n    svc --> db[("Store';
  const c = truncatedMermaidCandidates(src);
  assert.ok(c.every((x) => (x.match(/^\s*subgraph\b/gm) || []).length === (x.match(/^\s*end\s*$/gm) || []).length), c.join('\n---\n'));
  assert.ok(c.some((x) => /gw\["Gateway"\] --> svc\["Service"\]\n\s*end$/.test(x)));
});

test('nested subgraphs are all closed', () => {
  const src = 'flowchart TB\n  subgraph A\n    subgraph B\n      x --> y\n      y --> z["half';
  const c = truncatedMermaidCandidates(src);
  const drawn = c[1];
  assert.equal((drawn.match(/^\s*end\s*$/gm) || []).length, 2);
});

test('a sequence alt/loop frame left open is closed; else is not an opener', () => {
  const src = 'sequenceDiagram\n  participant C as Client\n  participant S as Server\n  alt ok\n    C->>S: save\n  else conflict\n    S-->>C: rebase\n    loop retry\n      C->>S: resen';
  const c = truncatedMermaidCandidates(src);
  assert.equal((c[1].match(/^\s*end\s*$/gm) || []).length, 2);
});

test('class / state / er bodies left open get their closing brace (braces in quotes ignored)', () => {
  const er = 'erDiagram\n  USER ||--o{ ORDER : places\n  USER {\n    string id PK\n    string name "a {b}"\n    string em';
  const c = truncatedMermaidCandidates(er);
  assert.ok(c[1].endsWith('}'), c[1]);
  // Exactly one closer added: "||--o{" is a crow's foot, not a body to close.
  assert.equal(c[1], 'erDiagram\n  USER ||--o{ ORDER : places\n  USER {\n    string id PK\n    string name "a {b}"\n}');
  // A diagram made only of relationships has nothing open.
  const rels = 'erDiagram\n  USER ||--o{ ORDER : places\n  ORDER }|..|{ ITEM : holds\n  ITEM }o--|| SKU : is';
  assert.equal(truncatedMermaidCandidates(rels)[0], rels);
  const st = 'stateDiagram-v2\n  [*] --> Active\n  state Active {\n    Idle --> Busy : job\n    Busy --> Id';
  assert.ok(truncatedMermaidCandidates(st)[1].trimEnd().endsWith('}'));
});

test('lines are only removed: every candidate is the arrived text cut short, plus closers', () => {
  const src = 'flowchart LR\n  subgraph S\n    a --> b\n    b --> c\n    c --> d\n    d --> e["x';
  for (const cand of truncatedMermaidCandidates(src)) {
    const body = cand.split('\n').filter((l) => !/^\s*end\s*$/.test(l)).join('\n');
    assert.ok(src.startsWith(body), `not a prefix:\n${cand}`);
  }
});

test('nothing to draw: header only, comments only, empty', () => {
  assert.deepEqual(truncatedMermaidCandidates(''), []);
  assert.deepEqual(truncatedMermaidCandidates('flowchart LR'), []);
  assert.deepEqual(truncatedMermaidCandidates('flowchart LR\n  %% layout'), []);
  assert.deepEqual(truncatedMermaidCandidates('   \n\n'), []);
});

test('bounded: at most maxCandidates, dropping at most maxDroppedLines', () => {
  const lines = ['flowchart LR'];
  for (let i = 0; i < 100; i += 1) lines.push(`  n${i} --> n${i + 1}`);
  const c = truncatedMermaidCandidates(lines.join('\n'));
  assert.ok(c.length <= SALVAGE_LIMITS.maxCandidates);
  const shortest = Math.min(...c.map((x) => x.split('\n').length));
  assert.ok(lines.length - shortest <= SALVAGE_LIMITS.maxDroppedLines);
});

test('CRLF text and trailing blank lines are handled', () => {
  const c = truncatedMermaidCandidates('flowchart LR\r\n  a --> b\r\n  b --> c\r\n\r\n');
  assert.equal(c[0], 'flowchart LR\n  a --> b\n  b --> c');
});

test('the customer-shaped cut: every salvaged flowchart candidate passes the app policy', () => {
  const src = [
    'flowchart LR',
    '  client["Editor Client"] -->|"websocket"| edge["Edge Gateway"]',
    '  edge -->|"route by doc id"| room["Doc Session Node"]',
    '  subgraph Store["Durable storage"]',
    '    log[("Op Log")]',
    '    snap[("Snapshot Store")]',
    '  end',
    '  room -->|"append"| log',
    '  room -.->|"pres',
  ].join('\n');
  const c = truncatedMermaidCandidates(src);
  assert.ok(c.length >= 2);
  for (const cand of c.slice(1)) assert.equal(checkDiagramSource(cand).ok, true, cand);
});

test('size ceilings: an oversized SVG is a size problem, and still refused across a process boundary', async () => {
  const { isDiagramSvgTooLarge, isSafeDiagramSvg, DIAGRAM_SVG_MAX_CHARS } = await import('../diagramPolicy.mjs');
  const big = '<svg>' + 'x'.repeat(DIAGRAM_SVG_MAX_CHARS) + '</svg>';
  assert.equal(isDiagramSvgTooLarge(big), true);
  assert.equal(isSafeDiagramSvg(big), false);
  // A 2.3 MB drawing (a 200-entity data model, measured) is within the ceiling.
  assert.equal(isDiagramSvgTooLarge('<svg>' + 'x'.repeat(2_300_000) + '</svg>'), false);
});
