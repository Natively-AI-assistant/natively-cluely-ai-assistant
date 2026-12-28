// 2026-12-28: the overview of a meeting's notes was parsed again on every
// render of its page. The real react-markdown renders here, with and without
// keepParsed. No platform input.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { keepParsed, KEPT_TEXTS } from '../keptMarkdown.mjs';

const TEXT = [
  '# Overview', '', 'A **bold** [link](https://example.com) and <b>html</b>, ~~gone~~, [bad](javascript:alert(1)).', '',
  '- one', '  - two', '- [x] done', '', '| a | b |', '|---|--:|', '| 1 | `2` |', '', '```js', 'x < 1', '```', '',
  'Note[^1] and [ref].', '', '[^1]: The note.', '', '[ref]: https://example.com/ref',
].join('\n');

let parses = 0;
function counted() {
  const parse = this.parser;
  this.parser = (text, file) => { parses++; return parse(text, file); };
}
const plain = (text, props) => renderToStaticMarkup(h(ReactMarkdown, { remarkPlugins: [remarkGfm], ...props }, text));
const KEPT = [remarkGfm, counted, keepParsed];
const kept = (text, props) => renderToStaticMarkup(h(ReactMarkdown, { remarkPlugins: KEPT, ...props }, text));

test('the page is the same as without it, however often it is drawn', () => {
  const want = plain(TEXT);
  assert.ok(want.includes('<table>') && want.includes('<del>gone</del>') && want.includes('type="checkbox"'));
  for (let i = 0; i < 4; i++) assert.equal(kept(TEXT), want, `drawing ${i + 1}`);
  // Other options on the same text do not leak into the kept tree.
  assert.equal(kept(TEXT, { skipHtml: true }), plain(TEXT, { skipHtml: true }));
  assert.equal(kept(TEXT), want);
});

test('a text is parsed once, another text on its own', () => {
  parses = 0;
  for (let i = 0; i < 5; i++) kept('First *text*');
  assert.equal(parses, 1);
  assert.equal(kept('Second *text*'), plain('Second *text*'));
  assert.equal(parses, 2);
});

test('only the texts used last are kept', () => {
  kept('text 0');
  for (let i = 1; i < KEPT_TEXTS; i++) kept(`text ${i}`);
  parses = 0;
  kept('text 0');
  assert.equal(parses, 0);
  kept('one more');
  kept('text 0');
  assert.equal(parses, 1);
  kept('text 1');
  assert.equal(parses, 2, 'the one unused longest had to go');
});

test('the overview uses it, from a list that never changes', () => {
  const page = fs.readFileSync(new URL('../../components/MeetingDetails.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('const OVERVIEW_REMARK = [remarkGfm, keepParsed];'));
  assert.ok(/remarkPlugins=\{OVERVIEW_REMARK\}\s+components=\{\{\s+img: MarkdownImage,\s+h1:/.test(page));
});
