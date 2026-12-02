// src/components/__tests__/GistChipNoFinishJump2026_12_03.test.mjs
//
// An answer moved by 6px the moment it finished streaming (the owner's screen
// recording, 2026-12-02). The streaming bubble paints the last paragraph with
// the gist chip straight after it, so `.markdown-content p:last-child` never
// matched and the paragraph kept its 6px bottom margin. The finished "What to
// answer" card wraps the paragraphs in their own .markdown-content, where the
// last one is :last-child and has no margin. The answer text above the chip
// therefore sat 6px lower once the finished card replaced the streaming one.
//
// Source reads only. In headless Chrome with src/index.css, the gap from the
// last paragraph to the chip read 14px streaming vs 8px finished before the
// fix, and 8px for streaming, finished, recap and code-fence layouts after it.
// The CSS has no platform branch.
//
// Run: node --experimental-strip-types --test src/components/__tests__/GistChipNoFinishJump2026_12_03.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(__dirname, '../..');
const overlay = fs.readFileSync(path.join(src, 'components/NativelyInterface.tsx'), 'utf8');
const css = fs.readFileSync(path.join(src, 'index.css'), 'utf8');

function ruleBody(selectorPattern) {
  const m = css.match(new RegExp(`${selectorPattern}[^{]*\\{([^}]*)\\}`));
  return m ? m[1] : null;
}

test('the streaming bubble puts the gist chip right after the last block', () => {
  // The case the rule exists for: chip as a sibling of the last <p>.
  assert.match(overlay, /node\.innerHTML = DOMPurify\.sanitize\(rawHtml \+ gistHtml\)/);
});

test('a paragraph or code block above the gist chip has no bottom margin, as a last child', () => {
  const body = ruleBody(String.raw`\.markdown-content p:has\(\+ \.overlay-gist-chip\),\s*\.markdown-content pre:has\(\+ \.overlay-gist-chip\)`);
  assert.ok(body, 'p/pre:has(+ .overlay-gist-chip) rule is missing');
  assert.match(body, /margin-bottom:\s*0 !important/);
});

test('a table above the gist chip has no bottom margin, as a last child', () => {
  const body = ruleBody(String.raw`\.markdown-content table:has\(\+ \.overlay-gist-chip\)`);
  assert.ok(body, 'table:has(+ .overlay-gist-chip) rule is missing');
  assert.match(body, /margin-bottom:\s*0/);
});

test('the rule matches what :last-child gives the finished card', () => {
  assert.match(ruleBody(String.raw`\.markdown-content p:last-child`) ?? '', /margin-bottom:\s*0 !important/);
  assert.match(ruleBody(String.raw`\.markdown-content pre:last-child`) ?? '', /margin-bottom:\s*0 !important/);
});
