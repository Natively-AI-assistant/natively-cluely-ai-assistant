// 2026-12-22: the notice card enters the way the launcher toasters do. One
// entrance for all of them lives in toasterMotion.ts; the browser-extension and
// demo-video cards import it instead of keeping copies, and the notice card's
// blocks and button row are its tiers. The REAL ServerNoticeCard is rendered to
// markup (react-dom/server, bundled by esbuild); GenieModal, the theme hook and
// framer-motion's reduced-motion hook are stood in for. No platform input.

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
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let render;
let motion;
let dir;
before(async () => {
  const framer = require.resolve('framer-motion', { paths: [ROOT] });
  const stubs = {
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /\/ui\/GenieModal$/ }, () => ({ path: 'genie', namespace: 'stub' }));
      b.onResolve({ filter: /\/hooks\/useResolvedTheme$/ }, () => ({ path: 'theme', namespace: 'stub' }));
      b.onResolve({ filter: /^framer-motion$/ }, () => ({ path: 'framer', namespace: 'stub' }));
      b.onLoad({ filter: /^genie$/, namespace: 'stub' }, () => ({
        loader: 'tsx', resolveDir: ROOT,
        contents: `import React from 'react';
          export const GenieModal = ({ children, cardProps }) => React.createElement('div', cardProps, children);`,
      }));
      b.onLoad({ filter: /^theme$/, namespace: 'stub' }, () => ({
        loader: 'ts', contents: `export const useResolvedTheme = () => globalThis.__noticeTheme ?? 'dark';`,
      }));
      // The real framer-motion, with the OS reduced-motion setting chosen by the test.
      b.onLoad({ filter: /^framer$/, namespace: 'stub' }, () => ({
        loader: 'ts', resolveDir: ROOT,
        contents: `export * from ${JSON.stringify(framer)};
          export const useReducedMotion = () => globalThis.__noticeReduced ?? false;`,
      }));
    },
  };
  const out = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ServerNoticeCard } from './src/components/notices/ServerNoticeCard';
        export * as motion from './src/components/onboarding/toasterMotion';
        export const html = (notice) => renderToStaticMarkup(React.createElement(ServerNoticeCard, { open: true, notice, onAction() {}, onClose() {} }));`,
      resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/server'], plugins: [stubs],
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-entrance-'));
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  // The bundle resolves react from the repo. A junction needs no rights on Windows.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  ({ html: render, motion } = require(file));
});
after(() => {
  delete globalThis.__noticeReduced;
  removeTreeWithLinks(dir, ['node_modules']);
});

function draw(reduced) {
  globalThis.__noticeReduced = reduced;
  const p = samplePayload();
  return render({ campaignId: p.campaign_id, version: 'v1', payload: p, images: { hero: PNG } });
}

test('one entrance for every toaster: the values the extension and demo cards had', () => {
  assert.deepEqual(motion.TOASTER_STAGGER, { hidden: {}, show: { transition: { staggerChildren: 0.04, delayChildren: 0.3 } } });
  assert.deepEqual(motion.TOASTER_ITEM, {
    hidden: { opacity: 0, y: 12, filter: 'blur(3px)' },
    show: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.5, ease: [0.23, 1, 0.32, 1] } },
  });
  assert.deepEqual(motion.TOASTER_ITEM_REDUCED, { hidden: { opacity: 0 }, show: { opacity: 1, transition: { duration: 0.3 } } });
});

test('the extension and demo cards import it rather than keep copies', () => {
  for (const rel of ['src/components/onboarding/BrowserExtensionToaster.tsx', 'src/components/onboarding/DemoVideoToaster.tsx']) {
    const src = read(rel);
    assert.match(src, /import \{ TOASTER_STAGGER, TOASTER_ITEM, TOASTER_ITEM_REDUCED \} from '\.\/toasterMotion';/, rel);
    assert.doesNotMatch(src, /staggerChildren|blur\(3px\)|EASE_FM/, `${rel} keeps no copy`);
  }
});

test('the notice card uses it: the column staggers, each block and the button row is a tier', () => {
  const card = read('src/components/notices/ServerNoticeCard.tsx');
  assert.match(card, /import \{ TOASTER_STAGGER, TOASTER_ITEM, TOASTER_ITEM_REDUCED \} from '\.\.\/onboarding\/toasterMotion';/);
  assert.match(card, /variants=\{TOASTER_STAGGER\} initial=\{reduced \? 'hidden' : false\} animate="show"/);
  assert.match(card, /const item = reduced \? TOASTER_ITEM_REDUCED : TOASTER_ITEM;/);
  assert.match(card, /<motion\.div variants=\{item\}[^>]*>\s*<NoticeBlockView/);
  assert.match(card, /<NoticeActionRow [^>]*variants=\{item\} \/>/);
  assert.match(read('src/components/notices/noticeBlocks.tsx'), /<motion\.div variants=\{variants\} role="group"/);
  assert.doesNotMatch(card, /staggerChildren|blur\(3px\)/, 'no copy of the values');
});

test('motion on: the genie pours the card out whole, so the blocks are drawn at rest (no second entrance)', () => {
  const html = draw(false);
  assert.doesNotMatch(html, /opacity:0[;"]/);
  assert.doesNotMatch(html, /blur\(3px\)/);
  assert.match(html, /Half price for two days/);
});

test('reduced motion: no genie, so the tiers fade in, with no movement and no blur', () => {
  const html = draw(true);
  const hidden = html.match(/style="[^"]*opacity:0[;"]/g) ?? [];
  // eyebrow, heading, text, price, countdown and the button row of the sample
  assert.equal(hidden.length, 6, 'every tier starts hidden');
  assert.doesNotMatch(html, /blur\(|translateY\(12px\)/, 'a fade only');
  assert.match(html, /role="group" style="[^"]*opacity:0[;"]/, 'the button row is a tier too');
});

test('the side panel holds still, as the extension card\'s does: no entrance of its own', () => {
  const html = draw(true);
  const panel = html.match(/<div style="flex:0 0 40%[^"]*"/);
  assert.ok(panel, 'panel drawn');
  assert.doesNotMatch(panel[0], /opacity/);
});
