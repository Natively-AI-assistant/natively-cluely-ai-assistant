// 2026-12-21: the launcher toasters' action row lives in one module
// (toasterActions.tsx) and the extension, demo-video, support and server
// notice cards draw it from there. Source-level, like the cards' own tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const code = (rel) => readFileSync(resolve(SRC, rel), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[^\n]*?\/\/[^\n]*$/gm, '');
const actions = code('components/onboarding/toasterActions.tsx');

const CARDS = {
  'components/onboarding/BrowserExtensionToaster.tsx': "'./toasterActions'",
  'components/onboarding/DemoVideoToaster.tsx': "'./toasterActions'",
  'components/SupportToaster.tsx': "'./onboarding/toasterActions'",
};

test('the three toasters import the shared row and keep no copy of their own', () => {
  for (const [file, from] of Object.entries(CARDS)) {
    const src = code(file);
    assert.ok(src.includes(`import { ToasterCta, ToasterTextButton, TOASTER_ACTION_ROW } from ${from};`), file);
    assert.doesNotMatch(src, /ctaActive|ctaPressed|CTA_IN|CTA_OUT|ArrowRight|padding: '9px 14px'|padding: '9px 0'/, file);
    assert.match(src, /<ToasterCta isLight=\{isLight\} label=\{/, file);
    assert.match(src, /<ToasterTextButton isLight=\{isLight\} label="(Not now|Maybe later)"/, file);
  }
  // the demo card keeps its 30px above the row; the others the row's 34px
  assert.ok(code('components/onboarding/DemoVideoToaster.tsx').includes("style={{ ...TOASTER_ACTION_ROW, paddingTop: '30px' }}"));
  assert.ok(code('components/onboarding/DemoVideoToaster.tsx').includes("<ToasterCta isLight={isLight} label={opening ? 'Opening YouTube' : 'Watch on YouTube'} onClick={handleWatch} busy={opening} open={visible} />"));
});

test('the shared row is the cards\' row, value for value', () => {
  assert.match(actions, /marginTop: 'auto', paddingTop: '34px',\s*display: 'flex', alignItems: 'center', gap: '22px', flexWrap: 'wrap',/);
  // outlined CTA
  assert.ok(actions.includes("padding: '9px 14px',") && actions.includes("borderRadius: '9px',"));
  assert.ok(actions.includes("? (ctaActive ? 'rgba(11,16,32,0.46)' : 'rgba(11,16,32,0.22)')"));
  assert.ok(actions.includes(": (ctaActive ? 'rgba(255,255,255,0.44)' : 'rgba(255,255,255,0.24)')}`"));
  assert.ok(actions.includes("? (ctaActive ? 'rgba(11,16,32,0.04)' : 'rgba(11,16,32,0)')"));
  assert.ok(actions.includes(": (ctaActive ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0)')"));
  assert.ok(actions.includes("color: ctaActive ? INK.strong : (isLight ? 'rgba(11,16,32,0.84)' : 'rgba(255,255,255,0.88)')"));
  assert.ok(actions.includes("fontSize: '13px', fontWeight: 500, letterSpacing: '-0.01em',"));
  assert.ok(actions.includes("<ArrowRight\n        size={14} strokeWidth={1.9} aria-hidden"));
  assert.ok(actions.includes("transform: ctaActive && !reduced ? 'translateX(3px)' : 'translateX(0)'"));
  assert.ok(actions.includes("transform: ctaPressed && !reduced ? 'scale(0.97)' : 'none'"));
  // keyboard focus shows the hover look, a scripted focus does not (toasterFocus2026_12_22.test.mjs)
  assert.ok(actions.includes("onFocus={e => { if (focusShowsLook(e.currentTarget)) setCtaActive(true); }}"));
  assert.ok(actions.includes("outline: 'none',"));
  // a card that never waits draws nothing about waiting (the support card)
  assert.ok(actions.includes('const waits = busy !== undefined;'));
  assert.ok(actions.includes("disabled={waits ? busy : undefined}"));
  assert.ok(actions.includes("${waits ? ` opacity 200ms ${EASE_CSS},` : ''} transform 120ms ${EASE_CSS}"));
  // hover state is dropped when the card closes
  assert.ok(actions.includes("if (!open) { setCtaActive(false); setCtaPressed(false); }"));
  // the quiet decline
  assert.ok(actions.includes("background: 'none', border: 0, padding: '9px 0',"));
  assert.ok(actions.includes("fontSize: '13px', fontWeight: 500, letterSpacing: '-0.008em',"));
  assert.ok(actions.includes('onMouseEnter={e => (e.currentTarget.style.color = INK.body)}'));
  assert.ok(actions.includes('onFocus={e => (e.currentTarget.style.color = INK.body)}'));
  // the extension card's measured ink
  assert.match(actions, /const INK_DARK = \{\s*strong: '#F2F2F4',\s*body:\s+'rgba\(255,255,255,0\.66\)',\s*faint:\s+'rgba\(255,255,255,0\.48\)',/);
  assert.match(actions, /const INK_LIGHT = \{\s*strong: '#0B1020',\s*body:\s+'rgba\(11,16,32,0\.68\)',\s*faint:\s+'rgba\(11,16,32,0\.58\)',/);
  assert.doesNotMatch(actions, /process\.platform|darwin|win32/);
});
