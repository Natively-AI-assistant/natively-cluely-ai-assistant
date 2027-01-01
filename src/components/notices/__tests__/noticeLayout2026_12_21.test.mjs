// 2026-12-21: the layout choices, drawn. The REAL ServerNoticeCard (with its
// real blocks and the toasters' action row) is rendered to markup with
// react-dom/server, bundled by esbuild. Only GenieModal (a portal and a genie,
// nothing to see in markup) and the theme hook (reads <html>) are stood in for.
// The style values checked are the ones the browser gets. No platform input.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { samplePayload } from '../../../lib/notices/__tests__/fixtures/samplePayload.mjs';
import { removeTreeWithLinks } from '../../../../electron/services/__tests__/isolatedDistTree.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let render;
let dir;
before(async () => {
  const stubs = {
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /\/ui\/GenieModal$/ }, () => ({ path: 'genie', namespace: 'stub' }));
      b.onResolve({ filter: /\/hooks\/useResolvedTheme$/ }, () => ({ path: 'theme', namespace: 'stub' }));
      b.onLoad({ filter: /^genie$/, namespace: 'stub' }, () => ({
        loader: 'tsx', resolveDir: ROOT,
        contents: `import React from 'react';
          export const GenieModal = ({ children, cardProps }) => React.createElement('div', cardProps, children);`,
      }));
      b.onLoad({ filter: /^theme$/, namespace: 'stub' }, () => ({
        loader: 'ts', contents: `export const useResolvedTheme = () => globalThis.__noticeTheme ?? 'dark';`,
      }));
    },
  };
  const out = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ServerNoticeCard } from './src/components/notices/ServerNoticeCard';
        export const html = (notice) => renderToStaticMarkup(React.createElement(ServerNoticeCard, { open: true, notice, onAction() {}, onClose() {} }));`,
      resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/server'], plugins: [stubs],
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-layout-'));
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  // The bundle resolves react from the repo. A junction needs no rights on Windows.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  render = require(file).html;
});
after(() => removeTreeWithLinks(dir, ['node_modules']));

function draw(edit) {
  const p = samplePayload();
  edit?.(p);
  return render({ campaignId: p.campaign_id, version: 'v1', payload: p, images: { hero: PNG } });
}
const blockOf = (p, type) => p.message.blocks.find((b) => b.type === type);
const styleOf = (html, tag, text) => {
  const m = html.match(new RegExp(`<${tag}[^>]*style="([^"]*)"[^>]*>${text}<`));
  assert.ok(m, `${tag} "${text}" drawn`);
  return m[1];
};

test('defaults follow the other launcher toasters: a large light heading and a plain small eyebrow', () => {
  const html = draw((p) => { delete blockOf(p, 'heading').size; });
  const h = styleOf(html, 'h2', 'Half price for two days');
  assert.match(h, /font-size:34px;font-weight:300;letter-spacing:-0.032em;line-height:1.08/);
  assert.match(h, /text-wrap:balance/, 'a wrapped heading leaves no word alone on its last line');
  const eyebrow = styleOf(html, 'div', 'New Year sale');
  assert.match(eyebrow, /font-size:12px;font-weight:500;letter-spacing:-0.005em/);
  assert.doesNotMatch(eyebrow, /text-transform/);
});

test('weight bold is the permissions-card title; caps is the spaced-capitals eyebrow', () => {
  const html = draw((p) => { Object.assign(blockOf(p, 'heading'), { weight: 'bold', size: 'lg' }); blockOf(p, 'eyebrow').caps = true; });
  assert.match(styleOf(html, 'h2', 'Half price for two days'), /font-size:24px;font-weight:700/);
  assert.match(styleOf(html, 'div', 'New Year sale'), /font-size:11px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase/);
  // the light scale: md 24, xl 44 (the extension card's heading)
  assert.match(styleOf(draw((p) => { blockOf(p, 'heading').size = 'xl'; }), 'h2', 'Half price for two days'), /font-size:44px;font-weight:300/);
  assert.match(styleOf(draw((p) => { blockOf(p, 'heading').size = 'md'; }), 'h2', 'Half price for two days'), /font-size:24px;font-weight:300/);
});

test("sizes: 'md' is each piece's look before sizes existed; sm and lg step around it", () => {
  const list = (size) => draw((p) => { blockOf(p, 'list').size = size; }).match(/<li style="[^"]*font-size:([\d.]+)px/)[1];
  assert.deepEqual([list('sm'), list(undefined), list('lg')], ['12', '13', '14.5']);
  const amount = (size) => styleOf(draw((p) => { blockOf(p, 'price').size = size; }), 'span', '\\$9\\.99').match(/font-size:([\d.]+)px/)[1];
  assert.deepEqual([amount('sm'), amount(undefined), amount('lg')], ['24', '30', '38']);
  const timer = (size) => draw((p) => { blockOf(p, 'countdown').size = size; }).match(/<span role="timer" style="font-size:([\d.]+)px/)[1];
  assert.deepEqual([timer('sm'), timer(undefined), timer('lg')], ['13', '15', '18']);
  const text = (size) => styleOf(draw((p) => { p.message.blocks.splice(2, 0, { type: 'text', text: 'Body copy.', ...(size ? { size } : {}) }); }), 'p', 'Body copy\\.').match(/font-size:([\d.]+)px/)[1];
  assert.deepEqual([text('sm'), text(undefined), text('lg')], ['12.5', '13.5', '15']);
  const eyebrow = (size) => styleOf(draw((p) => { blockOf(p, 'eyebrow').size = size; }), 'div', 'New Year sale').match(/font-size:([\d.]+)px/)[1];
  assert.deepEqual([eyebrow('sm'), eyebrow(undefined), eyebrow('lg')], ['11', '12', '13']);
});

// The words' column, the panel's slot, and where the X is.
function layout(html) {
  const words = html.match(/<div style="(flex:1 1 (?:60|100)%[^"]*)">/)[1];
  const slot = html.match(/<div style="(flex:0 0 40%[^"]*)">/)?.[1] ?? null;
  const closeAt = html.indexOf('aria-label="Close"');
  const slotAt = slot ? html.indexOf('flex:0 0 40%') : -1;
  return { words, slot, closeOnPanel: slotAt >= 0 && closeAt > slotAt };
}

test('panel right (default): words first with 28px against the panel, the X on the panel', () => {
  const l = layout(draw());
  assert.match(l.words, /padding:40px 28px 34px 40px;order:1/);
  assert.match(l.slot, /padding:8px 8px 8px 0;display:flex;order:2/);
  assert.equal(l.closeOnPanel, true);
});

test('panel left: the split and its padding mirrored, the X at the card top right on the words side', () => {
  const html = draw((p) => { p.message.side_panel.position = 'left'; });
  const l = layout(html);
  assert.match(l.words, /padding:40px 48px 34px 28px;order:2/);
  assert.match(l.slot, /padding:8px 0 8px 8px;display:flex;order:1/);
  assert.equal(l.closeOnPanel, false);
  assert.match(html, /<button type="button" aria-label="Close" style="position:absolute;top:16px;right:16px/);
  // a colour panel on the left keeps its grid and mark
  const color = draw((p) => { p.message.side_panel = { kind: 'color', color: '#E6E3FA', position: 'left' }; });
  assert.match(layout(color).slot, /order:1/);
  assert.match(color, /background-size:24px 24px/);
  assert.match(color, /<svg/);
});

test('no panel: the words take the full width, 48px on the right to clear the X', () => {
  const html = draw((p) => { delete p.message.side_panel; });
  const l = layout(html);
  assert.match(l.words, /flex:1 1 100%;min-width:0;padding:40px 48px 34px 40px/);
  assert.equal(l.slot, null);
  assert.match(html, /aria-label="Close" style="position:absolute;top:16px;right:16px/);
});

test('buttons: "Get the offer" is the outlined CTA, a dismiss "Not now" a text button', () => {
  const html = draw((p) => {
    blockOf(p, 'buttons').items = [
      { id: 'get_offer', label: 'Get the offer', style: 'primary', action: { type: 'open_url', url: 'https://heynatively.com/' } },
      { id: 'not_now', label: 'Not now', style: 'secondary', action: { type: 'dismiss' } },
    ];
  });
  assert.match(html, /<button data-notice-primary="" type="button" style="display:inline-flex[^"]*border-radius:9px;border:1px solid[^"]*"><span>Get the offer<\/span><svg/);
  assert.match(html, /<button type="button" style="background:none;border:0;padding:9px 0[^"]*">Not now<\/button>/);
});

// ─── 2026-12-22: height, rhythm and the remaining details ─────────────

const outer = (html) => html.match(/<div role="dialog"[^>]*><div style="(position:relative;display:flex;align-items:stretch;[^"]*)">/)[1];

test('a picture panel keeps the full 440; a colour panel or none fits the words, 260 to 440', () => {
  assert.match(outer(draw()), /height:440px/);
  assert.doesNotMatch(outer(draw()), /min-height/);
  for (const edit of [(p) => { delete p.message.side_panel; }, (p) => { p.message.side_panel = { kind: 'color', color: '#E6E3FA' }; }]) {
    const html = draw(edit);
    assert.match(outer(html), /min-height:260px;max-height:440px/);
    assert.doesNotMatch(outer(html), /(^|;)height:/);
    // the words are centred when the card is at its minimum, and the buttons
    // sit the row's 34px under the last block instead of being pinned down
    assert.match(html, /flex-direction:column;overflow:hidden;justify-content:center/);
    assert.match(html, /<div role="group" style="margin-top:0;padding-top:34px;[^"]*row-gap:6px/);
    // the blocks do not grow to push the row down; they shrink (and are cut) past the maximum
    assert.match(html, /<div style="flex:0 1 auto;min-height:0;align-self:stretch;overflow:hidden/);
  }
  // the picture card pins the row to the bottom as before
  const pic = draw();
  assert.match(pic, /<div role="group" style="margin-top:auto;padding-top:28px/);
  assert.match(pic, /<div style="flex:1 1 auto;min-height:0;align-self:stretch;overflow:hidden/);
});

test('the space under the eyebrow is 20px, under the heading 16px, between other blocks 12px', () => {
  const html = draw();
  const gaps = [...html.matchAll(/<div aria-hidden="true" style="flex:none;height:(\d+)px"><\/div>/g)].map((m) => Number(m[1]));
  // eyebrow, heading, price, list, countdown (buttons are their own row)
  assert.deepEqual(gaps, [20, 16, 12, 12]);
});

test('the countdown label is plain by default, like the eyebrow; caps gives the spaced capitals', () => {
  const plain = styleOf(draw(), 'span', 'Ends in');
  assert.match(plain, /font-size:12px;font-weight:500;letter-spacing:-0.005em/);
  assert.doesNotMatch(plain, /text-transform/);
  assert.match(styleOf(draw((p) => { blockOf(p, 'countdown').caps = true; }), 'span', 'Ends in'), /font-size:11px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase/);
});

test('small labels take the toasters\' quiet ink: a step under the body in dark, the body tone in light', () => {
  // default dark muted rgba(255,255,255,0.66) x 0.79 = 0.521 (the toasters' quiet is 0.52)
  assert.match(styleOf(draw(), 'div', 'New Year sale'), /color:rgba\(255,255,255,0.521\)/);
  globalThis.__noticeTheme = 'light';
  try {
    assert.match(styleOf(draw(), 'div', 'New Year sale'), /color:rgba\(11,16,32,0.68\)/);
  } finally {
    delete globalThis.__noticeTheme;
  }
});

test('price is semibold like the toasters\' figures; body text stops at a readable measure', () => {
  assert.match(styleOf(draw(), 'span', '\\$9\\.99'), /font-size:30px;font-weight:600/);
  const text = styleOf(draw((p) => { delete p.message.side_panel; p.message.blocks.splice(2, 0, { type: 'text', text: 'Body copy.' }); }), 'p', 'Body copy\\.');
  assert.match(text, /max-width:440px/);
});

test('the close: 30px hit area, and a small press like the toasters\' close (not under reduced motion)', () => {
  const html = draw((p) => { delete p.message.side_panel; });
  assert.match(html, /aria-label="Close" style="position:absolute;top:16px;right:16px;z-index:2;width:30px;height:30px/);
  const src = fs.readFileSync(path.join(ROOT, 'src/components/notices/ServerNoticeCard.tsx'), 'utf8');
  assert.match(src, /onMouseDown=\{\(e\) => \{ if \(!reduced\) e\.currentTarget\.style\.transform = 'scale\(0\.92\)'; \}\}/);
  assert.match(src, /onMouseLeave=\{\(e\) => \{ e\.currentTarget\.style\.opacity = String\(rest\); e\.currentTarget\.style\.transform = 'scale\(1\)'; \}\}/);
});

test('every style limit at once (80-character heading, 400 characters of text, 6 list items, 28-character label, 3 buttons) draws within 440, buttons in one wrapping row, the overflow fading', () => {
  const html = draw((p) => {
    p.message.side_panel = { kind: 'color', color: '#E6E3FA' };
    blockOf(p, 'heading').text = 'x'.repeat(80);
    p.message.blocks.splice(2, 0, { type: 'text', text: 'y'.repeat(400) });
    blockOf(p, 'list').items = ['a', 'b', 'c', 'd', 'e', 'f'];
    blockOf(p, 'buttons').items = [
      { id: 'one', label: 'z'.repeat(28), style: 'primary', action: { type: 'open_url', url: 'https://heynatively.com/' } },
      { id: 'two', label: 'See plans', style: 'secondary', action: { type: 'open_app', target: 'plans' } },
      { id: 'three', label: 'Not now', style: 'plain', action: { type: 'dismiss' } },
    ];
  });
  assert.match(outer(html), /max-height:440px/);
  const from = html.indexOf('<div role="group"');
  const row = html.slice(from, html.indexOf('</div>', from));
  assert.equal((row.match(/<button /g) || []).length, 3);
  assert.match(row, /flex-wrap:wrap/);
  // the cut fades rather than slicing a line: set when the blocks overflow
  const src = fs.readFileSync(path.join(ROOT, 'src/components/notices/ServerNoticeCard.tsx'), 'utf8');
  assert.match(src, /const check = \(\) => setCut\(el\.scrollHeight > el\.clientHeight \+ 1\);/);
  assert.match(src, /for \(const child of Array\.from\(el\.children\)\) ro\.observe\(child\);/, 'a block growing inside an area of the same height is seen');
  assert.match(src, /\.\.\.\(cut \? \{ maskImage: CUT_FADE, WebkitMaskImage: CUT_FADE \} : null\)/);
});
