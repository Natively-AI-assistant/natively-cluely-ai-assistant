// The launcher's Christmas theme, source checks: these components need a DOM.
// docs/superpowers/specs/2026-12-23-christmas-theme-design.md
// Renderer only, no platform branch: the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const launcher = read('src/components/Launcher.tsx');
const css = read('src/components/xmas/xmas.css');
const calCss = read('src/components/ui/UpcomingCalendarCard.css');

test('the ornaments move by transform and opacity only', () => {
  const frames = [...css.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)];
  assert.ok(frames.length >= 4, `found ${frames.length} keyframes`);
  for (const [, body] of frames) {
    for (const [, prop] of body.matchAll(/([a-z-]+):/g)) assert.ok(['transform', 'opacity'].includes(prop), prop);
  }
});

test('reduced motion stops everything, a blurred window pauses it, a meeting takes the snow away', () => {
  const reduced = css.slice(css.indexOf('prefers-reduced-motion: reduce'));
  assert.match(reduced, /\.xmas-move\s*\{\s*animation: none;/);
  assert.match(css, /\[data-xmas='still'\] \.xmas-move,\s*\[data-xmas='meeting'\] \.xmas-move \{\s*animation-play-state: paused;/);
  assert.match(css, /\[data-xmas='meeting'\] \.xmas-snow \{\s*display: none;/);
  // Every animated class is an .xmas-move, or the three rules above miss it.
  for (const f of ['src/components/xmas/XmasSnow.tsx', 'src/components/xmas/XmasScene.tsx']) {
    for (const [, cls] of read(f).matchAll(/className=(?:"|\{`)([^"`]*xmas-(?:fall|sway|bells|lights)[^"`]*)/g)) assert.ok(cls.includes('xmas-move'), `${f}: ${cls}`);
  }
});

test('the ornaments are decoration: hidden from screen readers, never in the way of a click', () => {
  assert.match(read('src/components/xmas/XmasSnow.tsx'), /aria-hidden="true"/);
  assert.match(read('src/components/xmas/XmasScene.tsx'), /aria-hidden="true"/);
  assert.match(css, /\.xmas-snow \{[^}]*pointer-events: none;/);
});

test('the launcher marks its state only while the theme is on', () => {
  assert.match(launcher, /const festive = useXmasTheme\(\)\.on;/);
  assert.match(launcher, /data-xmas=\{festive \? \(isMeetingActive \? 'meeting' : windowFocused \? 'live' : 'still'\) : undefined\}/);
  assert.match(launcher, /\{festive && <XmasSnow place="hero" light=\{isLight\} \/>\}/);
});

test('no snowy ground on the feature card: the trees run past its bottom edge', () => {
  assert.doesNotMatch(css + read('src/components/xmas/XmasScene.tsx'), /xmas-ground/);
  for (const side of ['left', 'right']) assert.match(css, new RegExp(`\\.xmas-trees-${side} \\{[^}]*bottom: -13px;`));
});

test('the grey area keeps its own grey', () => {
  assert.ok(launcher.includes("className={`${isLight ? 'bg-bg-secondary' : 'bg-bg-elevated'} px-8 pt-6 pb-8 border-b border-border-subtle shrink-0${festive ? ' relative' : ''}`}"));
  assert.doesNotMatch(css, /\.xmas-hero[^{]*\{[^}]*background(-color)?:/);
});

test('Start is green with the theme and a running meeting is blue, so the two never match', () => {
  const blue = "'from-sky-400 via-sky-500 to-blue-600'", green = "'from-emerald-400 via-emerald-500 to-green-600'";
  assert.ok(launcher.includes(`const CTA_BLUE = { glow: '14, 165, 233', glowAlpha: '0.4', gradient: ${blue} };`));
  assert.ok(launcher.includes(`const CTA_GREEN = { glow: '16, 185, 129', glowAlpha: '0.45', gradient: ${green} };`));
  assert.match(launcher, /const \[ctaIdle, ctaMeeting\] = festive \? \[CTA_GREEN, CTA_BLUE\] : \[CTA_BLUE, CTA_GREEN\];/);
});

test('only the launcher wears the star, and only with the theme', () => {
  const users = ['Launcher', 'MeetingChatOverlay', 'MeetingDetails', 'GlobalChatOverlay', 'KeyArrivalPrompt'].filter((n) => read(`src/components/${n}.tsx`).includes('starDot'));
  assert.deepEqual(users, ['Launcher']);
  assert.match(launcher, /starDot=\{festive \? \(isLight \? '#a8741a' : '#e6b852'\) : undefined\}/);
});

test('both cards take the theme from the launcher and are plain without it', () => {
  assert.match(launcher, /<FeatureSpotlight festive=\{festive\} \/>/);
  assert.match(launcher, /<UpcomingCalendarCard\s+className="md:col-span-1"\s+festive=\{festive\}/);
  assert.match(read('src/components/FeatureSpotlight.tsx'), /festive = false/);
  assert.match(read('src/components/ui/UpcomingCalendarCard.tsx'), /festive = false/);
});

test('no violet is left on the crimson calendar card', () => {
  const at = calCss.indexOf('.cal-xmas');
  assert.ok(at > 0);
  const xmas = calCss.slice(at);
  for (const token of ['--cal-accent', '--cal-lead', '--cal-card', '--cal-ring', '--cal-rim', '--cal-shadow', '--cta-edge-hi', '--cta-edge-mid']) assert.ok(xmas.includes(`${token}:`), token);
  for (const rule of ['[data-depth="1"] .cal-banner', '[data-depth="2"] .cal-banner', '.cal-classic-peek--mid', '.cal-classic-peek--back', '.cal-tile-weekday', '.cal-tile-arc', '.cal-classic-more', '.cal-banner::after']) assert.ok(xmas.includes(`.cal-xmas`) && xmas.includes(rule), rule);
});

test('the live overlay never sees the theme', () => {
  for (const f of ['src/components/NativelyInterface.tsx', 'src/components/SettingsPopup.tsx']) assert.ok(!/xmas/i.test(read(f)), f);
});
