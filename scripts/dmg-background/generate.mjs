#!/usr/bin/env node
/**
 * Regenerate build/dmg-background.tiff, the macOS installer (DMG) window picture:
 * "To install, drag Natively to Applications" in EB Garamond with a hand-drawn
 * periwinkle arrow between where Finder puts the app icon and the Applications link.
 *
 *   node scripts/dmg-background/generate.mjs            # writes build/dmg-background.tiff
 *   node scripts/dmg-background/generate.mjs --preview  # also writes 1x/2x PNGs next to it
 *
 * macOS only: the DMG is a macOS artifact and `tiffutil` (which joins the 1x and 2x
 * renders into one HiDPI TIFF that Finder scales correctly) ships only with macOS.
 * The TIFF is committed, so release builds never run this script.
 *
 * Positions come from scripts/lib/dmg-layout.cjs, the same numbers create-dmg gets.
 * Fonts: EB Garamond (SIL OFL 1.1, see fonts/LICENSE-OFL.txt).
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const { DMG_LAYOUT, DMG_BACKGROUND } = require('../lib/dmg-layout.cjs');

if (process.platform !== 'darwin') {
  console.error('generate.mjs needs macOS (tiffutil). The committed build/dmg-background.tiff is used as-is elsewhere.');
  process.exit(1);
}

const { width: W, height: H } = DMG_LAYOUT.window;
const APP = DMG_LAYOUT.app;
const DROP = DMG_LAYOUT.applicationsLink;
const HALF = DMG_LAYOUT.iconSize / 2;

const GROUND = 'linear-gradient(180deg,#F6F8FF 0%,#EEF1FF 100%)'; // periwinkle-50 → a touch deeper
const INK = '#1B2852'; // periwinkle-900
const ARROW = '#7F9FFE';

const font = (f) => `data:font/woff2;base64,${fs.readFileSync(path.join(HERE, 'fonts', f)).toString('base64')}`;

// A swoop with one loop, then an open arrowhead, in the gap between the two icons.
function arrowSvg() {
  const x0 = APP.x + HALF + 18;
  const x1 = DROP.x - HALF - 18;
  const y = APP.y - 4;
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="position:absolute;inset:0" aria-hidden="true">
  <g fill="none" stroke="${ARROW}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M ${x0} ${y - 22}
             C ${x0 - 6} ${y + 18}, ${x0 + 30} ${y + 34}, ${x0 + 58} ${y + 22}
             C ${x0 + 82} ${y + 12}, ${x0 + 92} ${y - 18}, ${x0 + 74} ${y - 20}
             C ${x0 + 56} ${y - 22}, ${x0 + 58} ${y + 18}, ${x0 + 84} ${y + 20}
             C ${x0 + 100} ${y + 21}, ${x1 - 22} ${y + 6}, ${x1} ${y + 2}"/>
    <path d="M ${x1 - 14} ${y - 10} L ${x1 + 1} ${y + 2} L ${x1 - 12} ${y + 15}"/>
  </g>
</svg>`;
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:G;src:url(${font('eb-garamond-normal-latin-400-800.woff2')}) format('woff2');font-weight:400 800;font-style:normal}
@font-face{font-family:G;src:url(${font('eb-garamond-italic-latin.woff2')}) format('woff2');font-weight:400;font-style:italic}
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}
body{background:${GROUND};position:relative;font-family:G,serif;color:${INK}}
h1{position:absolute;top:62px;left:0;right:0;margin:0;text-align:center;font-weight:400;font-size:50px;line-height:62px;letter-spacing:-0.01em}
</style></head><body>
<h1>To install, <em>drag</em> Natively<br>to Applications</h1>
${arrowSvg()}
</body></html>`;

async function launch() {
  const { chromium } = require('@playwright/test');
  try {
    return await chromium.launch();
  } catch {
    // No Playwright-managed browser downloaded: use the installed Google Chrome.
    return chromium.launch({ channel: 'chrome' });
  }
}

const preview = process.argv.includes('--preview');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-dmg-bg-'));
const browser = await launch();
try {
  const shots = [];
  for (const scale of [1, 2]) {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    const out = path.join(work, scale === 1 ? 'bg.png' : 'bg@2x.png');
    await page.screenshot({ path: out });
    await page.close();
    shots.push(out);
  }
  fs.mkdirSync(path.dirname(DMG_BACKGROUND), { recursive: true });
  execFileSync('tiffutil', ['-cathidpicheck', shots[0], shots[1], '-out', DMG_BACKGROUND], { stdio: 'inherit' });
  if (preview) {
    const base = DMG_BACKGROUND.replace(/\.tiff$/, '');
    fs.copyFileSync(shots[0], `${base}.preview.png`);
    fs.copyFileSync(shots[1], `${base}.preview@2x.png`);
  }
  console.log(`wrote ${path.relative(process.cwd(), DMG_BACKGROUND)} (${W}×${H} pt, 1x + 2x)`);
} finally {
  await browser.close();
  fs.rmSync(work, { recursive: true, force: true });
}
