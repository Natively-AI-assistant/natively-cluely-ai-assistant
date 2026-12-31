// What is sent of a code editor: its lines in the order on screen, with their
// indentation, once, and a note when the editor draws only part of the file.
// Run: node --test src/__tests__/editor-code.test.mjs  (after build:test)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml } from './fake-html.mjs';

const { extractPageContent } = await import('../../dist-test/extract.js');
const { smartCapture } = await import('../../dist-test/capture/smart-capture.js');

const NOTE = '…(only the lines on screen; the file goes on above or below them)';
const LINE = 20;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const JAVA = ['class Solution {', '    public int sum(int[] nums) {', '        int s = 0;', '        for (int n : nums) s += n;', '        return s;', '    }', '}'];

/**
 * Monaco as it draws `file` with the lines from..to on screen. `order`: how its
 * line elements stand in the page. `height`: of the whole text.
 */
function monaco(file, { from = 1, to = file.length, order, height = file.length * LINE, view = (to - from + 1) * LINE, numbers = true } = {}) {
  const shown = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const line = (n) => `<div class="view-line" style="top:${(n - 1) * LINE}px;height:${LINE}px;"><span>${esc(file[n - 1]).replace(/ /g, '\u00a0')}</span></div>`;
  return `<div class="monaco-editor" data-mode-id="java"><div class="overflow-guard" style="width:500px;height:${view}px;">
    <div class="margin-view-overlays">${numbers ? shown.map((n) => `<div class="line-numbers">${n}</div>`).join('') : ''}</div>
    <div class="lines-content" style="top:${-(from - 1) * LINE}px;"><div class="view-lines" style="height:${height}px;">${(order ?? shown).map(line).join('')}</div></div>
  </div></div>`;
}
const page = (html, url = 'https://leetcode.com/problems/sum/') => parseHtml(`<body><h1>Sum</h1>${html}</body>`, { title: 'Sum', url });
const manual = (html, deps = {}) => extractPageContent({ document: page(html), getSelection: () => '', ...deps }).text;
const codeOf = (text) => /CODE ON PAGE[^\n]*\n([\s\S]*?)(?=\n\n(?:HEADINGS|RUN RESULT|---)|$)/.exec(text)?.[1];
const automatic = (html, url = 'https://leetcode.com/problems/sum/') => {
  const document = page(html, url);
  return smartCapture({ document, host: new URL(url).hostname, url, title: 'Sum', contextId: 'c', capturedAt: 0, captureMode: 'auto', autoEligibleOnly: true });
};

describe('a code editor is sent as it stands on screen', () => {
  test('Monaco: lines typed in the middle, whose elements stand at the end of the page', () => {
    const html = monaco(JAVA, { order: [1, 2, 3, 6, 7, 4, 5] });
    assert.equal(codeOf(manual(html)), JAVA.join('\n'));
    assert.equal(automatic(html).envelope.payload.visibleCode, JAVA.join('\n'));
  });

  test('the page text does not repeat the editor in another order', () => {
    const text = manual(monaco(JAVA, { order: [7, 6, 5, 4, 3, 2, 1] }));
    assert.equal(text.split('int s = 0;').length, 2, text);
  });

  test('the first line on screen keeps its indentation', () => {
    const code = codeOf(manual(monaco(JAVA, { from: 3 })));
    assert.ok(code.startsWith('        int s = 0;\n        for'), code);
  });

  test('CodeMirror 5: its lines are <pre> elements, and are one block of code', () => {
    const html = `<div class="CodeMirror"><div class="CodeMirror-measure"><pre><span>xxxxxxxxxx</span></pre></div><div class="CodeMirror-code">${JAVA.map((l) => `<div><pre class="CodeMirror-line">${esc(l) || '\u200b'}</pre></div>`).join('')}</div></div>`;
    assert.equal(codeOf(manual(html)), JAVA.join('\n'));
    const { payload } = automatic(html).envelope;
    assert.equal(payload.visibleCode, JAVA.join('\n'));
    assert.equal(payload.examples, undefined);
  });

  test('Ace: the manual capture reads it, as the automatic one does', () => {
    const python = ['def solve(n):', '    best = 0', '    return best'];
    const html = `<div class="ace_editor"><div class="ace_gutter">${python.map((_, i) => `<div class="ace_gutter-cell">${i + 1}</div>`).join('')}</div><div class="ace_content">${python.map((l) => `<div class="ace_line">${l}</div>`).join('')}</div></div>`;
    assert.equal(codeOf(manual(html)), python.join('\n'));
  });
});

describe('an editor that shows part of a file says so', () => {
  const long = Array.from({ length: 60 }, (_, i) => `    line(${i + 1});`);
  const says = (html) => codeOf(manual(html)).endsWith(NOTE);

  test('Monaco: lines above, below, and with an empty screen below the last line', () => {
    assert.equal(says(monaco(long, { from: 1, to: 20 })), true, 'more below');
    assert.equal(says(monaco(long, { from: 41, to: 60 })), true, 'more above');
    assert.equal(says(monaco(long, { from: 41, to: 60, numbers: false })), true, 'more above, no line numbers');
    const beyond = (file, view) => file.length * LINE + view - LINE;
    assert.equal(says(monaco(long, { from: 1, to: 20, height: beyond(long, 400) })), true, 'more below, scrolls beyond the last line');
    assert.equal(automatic(monaco(long, { from: 1, to: 20 })).envelope.payload.visibleCode.endsWith(NOTE), true);
  });

  test('Monaco: a file that is all there is sent without the note', () => {
    const beyond = (file, view) => file.length * LINE + view - LINE;
    assert.equal(says(monaco(JAVA)), false, 'exactly as high as the editor');
    assert.equal(says(monaco(JAVA, { view: 600 })), false, 'shorter than the editor');
    assert.equal(says(monaco(JAVA, { view: 600, height: beyond(JAVA, 600) })), false, 'shorter, scrolls beyond the last line');
    assert.equal(says(monaco(JAVA, { view: 140, height: beyond(JAVA, 140) })), false, 'exactly as high, scrolls beyond the last line');
  });

  test('CodeMirror 6: a gap stands for the lines not drawn', () => {
    const cm6 = (gap) => `<div class="cm-editor"><div class="cm-content">${gap}${JAVA.map((l) => `<div class="cm-line">${esc(l)}</div>`).join('')}</div></div>`;
    assert.equal(says(cm6('<div class="cm-gap" style="height:900px"></div>')), true);
    assert.equal(says(cm6('')), false);
  });

  test('CodeMirror 5 and Ace: the first line number is not 1', () => {
    const cm5 = (first) => `<div class="CodeMirror"><div class="CodeMirror-code">${JAVA.map((l, i) => `<div><div class="CodeMirror-linenumber">${first + i}</div><pre class="CodeMirror-line">${esc(l)}</pre></div>`).join('')}</div></div>`;
    assert.equal(says(cm5(31)), true);
    assert.equal(says(cm5(1)), false);
  });
});

describe('highlighted text', () => {
  const selected = (text) => /highlighted text\)\n([\s\S]*?)(?=\n\n(?:CODE|HEADINGS|---)|$)/.exec(manual('<p>x</p>', { getSelection: () => text }))[1];

  test('code keeps its indentation and the spaces in its strings', () => {
    const code = 'def show(rows):\n    for row in rows:\n        print("a   b", row)  # two spaces';
    assert.equal(selected(code), code);
    assert.equal(selected(code.replace(/ /g, '\u00a0')), code, 'copied from Monaco, whose spaces are no-break spaces');
  });

  test('prose is tidied as before', () => {
    assert.equal(selected('Some   highlighted prose,  long enough to be   the question itself.'), 'Some highlighted prose, long enough to be the question itself.');
  });
});
