// What to draw when an answer ended inside a Mermaid block.
//
// The fence never closed: the answer was stopped, the stream failed, the model
// ran out of room, or it simply forgot the closing ```. The card used to say
// "The diagram was cut off before it finished" for every one of those, even
// when everything but the last half-written line was a valid diagram (and when
// nothing at all was missing but the fence).
//
// This module lists, most complete first, the versions of the arrived text
// worth trying: the text as it is, then with its last line(s) dropped, each
// with any block it left open (a subgraph, an alt/loop frame, a `{` body)
// closed. The caller draws the first one Mermaid accepts and labels it as the
// part that arrived. Nothing is invented: lines are only ever removed, and the
// only text added is the closer of a block the diagram itself opened.
//
// Pure: no DOM, no Mermaid. The card does the drawing.

export const SALVAGE_LIMITS = Object.freeze({
  /** Most trailing lines that may be dropped. A diagram missing more than this is not "nearly there". */
  maxDroppedLines: 12,
  /** Most candidates handed back (the card draws them one by one, so this bounds its work). */
  maxCandidates: 8,
});

function headerOf(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (t && !t.startsWith('%%')) return { index: i, text: t };
  }
  return null;
}

/** The family a header line names, for the purpose of closing blocks. */
function familyOf(header) {
  if (/^(flowchart|graph)\b/i.test(header)) return 'flowchart';
  if (/^sequenceDiagram\b/.test(header)) return 'sequence';
  if (/^stateDiagram(-v2)?\b/.test(header)) return 'brace';
  if (/^classDiagram(-v2)?\b/.test(header)) return 'brace';
  if (/^erDiagram\b/.test(header)) return 'brace';
  return 'flat';
}

const SEQUENCE_OPEN_RE = /^\s*(alt|opt|loop|par|par_over|critical|break|rect|box)\b/;
const END_RE = /^\s*end\s*$/;

/** How many blocks the given lines leave open, and the line that closes one. */
function openBlocks(lines, family) {
  let depth = 0;
  for (const line of lines) {
    if (family === 'flowchart') {
      if (/^\s*subgraph\b/.test(line)) depth += 1;
      else if (END_RE.test(line)) depth = Math.max(0, depth - 1);
    } else if (family === 'sequence') {
      if (SEQUENCE_OPEN_RE.test(line)) depth += 1;
      else if (END_RE.test(line)) depth = Math.max(0, depth - 1);
    } else if (family === 'brace') {
      // Braces outside quoted labels only, and not the ones in an ER
      // relationship's cardinality marks (`||--o{`, `}o..|{`), which are notation.
      const bare = line
        .replace(/"[^"]*"/g, '')
        .replace(/[}|][o|](?=\s*(?:--|\.\.))/g, '')
        .replace(/((?:--|\.\.)\s*)[o|][|{]/g, '$1');
      for (const ch of bare) {
        if (ch === '{') depth += 1;
        else if (ch === '}') depth = Math.max(0, depth - 1);
      }
    }
  }
  return { depth, closer: family === 'brace' ? '}' : 'end' };
}

/**
 * Versions of an unfinished Mermaid block to try drawing, most complete first.
 * Empty when there is not enough of a diagram to draw (a header and at least
 * one statement).
 *
 * @param {string} source  the block's content as it arrived (no fences)
 * @returns {string[]}
 */
export function truncatedMermaidCandidates(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const header = headerOf(lines);
  if (!header) return [];
  const family = familyOf(header.text);
  const out = [];
  const seen = new Set();
  for (let drop = 0; drop <= SALVAGE_LIMITS.maxDroppedLines && out.length < SALVAGE_LIMITS.maxCandidates; drop += 1) {
    const kept = lines.slice(0, lines.length - drop);
    // A header alone, or a header and nothing but comments, is not a diagram.
    const statements = kept.slice(header.index + 1).filter((l) => l.trim() && !l.trim().startsWith('%%'));
    if (statements.length === 0) break;
    // A dangling "%%" comment or blank tail adds nothing; trim it so equal candidates dedupe.
    while (kept.length > header.index + 1 && (!kept[kept.length - 1].trim() || kept[kept.length - 1].trim().startsWith('%%'))) kept.pop();
    const { depth, closer } = openBlocks(kept, family);
    const indent = (kept[kept.length - 1].match(/^\s*/) || [''])[0];
    const closed = depth > 0 ? [...kept, ...Array.from({ length: depth }, (_v, i) => `${indent.slice(0, Math.max(0, indent.length - 4 * (i + 1)))}${closer}`)] : kept;
    const candidate = closed.join('\n');
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out;
}
