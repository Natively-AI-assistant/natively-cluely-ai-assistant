// The optional email on the review card (Task 4, proper logging, 2026-12-17).
//
// Shown only to a person with neither a Natively API key nor a Pro licence
// (review:get-identity-kind says 'none'). It is the card's own note box, in one
// line: same classes, no new style, no focus ring. A wrong-looking address gets
// one short line and the review still goes, without it. The address goes into
// the review request and nowhere else.
//
// The field is rendered to markup (react-dom/server, bundled with esbuild); the
// card around it needs the app's modal machinery, so its wiring is read from the
// source, as the other card tests do. Same code on macOS and Windows.
//
// NOT checked here: how the card looks in the running app.
//
// Run: node --test src/components/__tests__/ReviewContactEmail2026_12_17.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { asReviewIdentityKind } from '../../lib/reviewContactEmail.mjs';
import { removeTreeWithLinks } from '../../../electron/services/__tests__/isolatedDistTree.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LABEL = 'Email (optional), so we can follow up';
const HINT = 'Check the email, or leave it empty';
const EMAIL = 'ada.lovelace@example.test';

let render;
let dir;
before(async () => {
  const out = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ReviewContactEmailField } from './src/components/ReviewContactEmailField';
        export const html = (props) => renderToStaticMarkup(React.createElement(ReviewContactEmailField, { value: '', touched: false, onChange() {}, onBlur() {}, disabled: false, ...props }));`,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/server'],
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-email-field-'));
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  // The bundle resolves react from the repo, not from the temp folder.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  render = require(file).html;
});
after(() => removeTreeWithLinks(dir, ['node_modules']));

describe('the field is shown only to a person with neither a key nor a licence', () => {
  test("'none' shows it, with the label as the placeholder and the accessible name", () => {
    const html = render({ identityKind: 'none' });
    assert.match(html, new RegExp(`placeholder="${LABEL.replace(/[()]/g, '\\$&')}"`));
    assert.match(html, new RegExp(`aria-label="${LABEL.replace(/[()]/g, '\\$&')}"`));
    assert.match(html, /<input /);
  });
  test("'key' and 'licence' do not", () => {
    assert.equal(render({ identityKind: 'key' }), '');
    assert.equal(render({ identityKind: 'licence' }), '');
  });
  test('while the answer is loading, or when it failed, it does not flash', () => {
    for (const kind of [null, undefined, 'unknown', '', 7]) assert.equal(render({ identityKind: kind }), '', String(kind));
  });
  test('asReviewIdentityKind accepts the three words and nothing else', () => {
    for (const k of ['key', 'licence', 'none']) assert.equal(asReviewIdentityKind(k), k);
    for (const v of [null, undefined, 'unknown', '', 7, {}, { ok: true }, 'None']) assert.equal(asReviewIdentityKind(v), null, JSON.stringify(v));
  });
});

describe('the field is the note box, in one line', () => {
  const css = read('src/components/ReviewModal.css');
  const field = read('src/components/ReviewContactEmailField.tsx');
  const modal = read('src/components/ReviewModal.tsx');
  const classesOf = (html) => [...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/));

  test('the wrapper and the input carry the note box classes, no others', () => {
    const html = render({ identityKind: 'none' });
    assert.match(html, /<div class="review-note"[^>]*><input [^>]*class="review-note-input"/);
    // the note box's own markup, for the same two classes
    assert.match(modal, /className=\{`review-note\$\{noteRequired \? " is-asking" : ""\}`\}/);
    assert.match(modal, /className="review-note-input"/);
    for (const c of classesOf(html)) assert.ok(new RegExp(`\\.${c}\\b`).test(css), `${c} is a class the card already styles`);
  });
  test('no new style: the card stylesheet and the field have no ring, outline or colour of their own', () => {
    assert.doesNotMatch(field, /\bring\b|ring-|outline|focus:|#[0-9a-f]{3,8}\b|rgb\(|rgba\(|hsl\(|<svg|lucide/i);
    assert.doesNotMatch(field, /<(?:Mail|AtSign|Inbox)\b/);
    assert.equal(/review-email|review-contact/.test(css), false, 'no new rule in ReviewModal.css');
  });
  test('it is an email field that does not fight autofill or spellcheck, and stops while sending', () => {
    const html = render({ identityKind: 'none', disabled: true });
    assert.match(html, /type="email"/);
    assert.match(html, /autoComplete="email"/);
    assert.match(html, /spellCheck="false"/);
    assert.match(html, /disabled=""/);
  });
  test('what was typed is what is shown', () => {
    assert.match(render({ identityKind: 'none', value: EMAIL }), new RegExp(`value="${EMAIL}"`));
  });
});

describe('a wrong-looking address gets one short line', () => {
  test('after the person leaves the field with something that is not an address', () => {
    const html = render({ identityKind: 'none', value: 'ada@', touched: true });
    assert.ok(html.includes(HINT));
    assert.equal(html.split(HINT).length - 1, 1);
  });
  test('not before they leave the field, not for an address, not for an empty box', () => {
    assert.equal(render({ identityKind: 'none', value: 'ada@', touched: false }).includes(HINT), false);
    assert.equal(render({ identityKind: 'none', value: EMAIL, touched: true }).includes(HINT), false);
    assert.equal(render({ identityKind: 'none', value: '', touched: true }).includes(HINT), false);
    assert.equal(render({ identityKind: 'none', value: '   ', touched: true }).includes(HINT), false);
  });
  test('the line uses a style the card already has', () => {
    const html = render({ identityKind: 'none', value: 'nope', touched: true });
    assert.match(html, /<p class="review-fineprint"[^>]*>Check the email, or leave it empty<\/p>/);
  });
  test('it never blocks Send: the field has nothing to do with canSubmit', () => {
    const modal = read('src/components/ReviewModal.tsx');
    assert.match(modal, /const canSubmit = rating >= 1 && rating <= 5 && !submitting && \(!noteRequired \|\| hasNote\)/);
  });
});

describe('the card sends the address with the review, only when it was asked for', () => {
  const modal = read('src/components/ReviewModal.tsx');
  const host = read('src/components/ReviewPromptHost.tsx');
  const about = read('src/components/AboutSection.tsx');
  const types = read('src/types/electron.d.ts');
  const hook = read('src/hooks/useReviewIdentityKind.ts');

  test('the card asks main for the kind each time it opens, and keeps nothing across opens', () => {
    assert.match(modal, /const identityKind = useReviewIdentityKind\(isOpen\)/);
    assert.match(hook, /reviewGetIdentityKind/);
    assert.match(hook, /setKind\(null\)/);
    assert.match(hook, /\.catch\(\(\) => \{[\s\S]*setKind\(null\)/, 'a failed answer is no answer');
  });
  test('the payload carries contactEmail only through contactEmailForSubmit', () => {
    assert.match(modal, /const contactEmail = contactEmailForSubmit\(email, identityKind\)/);
    assert.match(modal, /\.\.\.\(contactEmail \? \{ contactEmail \} : \{\}\)/);
  });
  test('the card passes the field the same state and a blur that marks it left', () => {
    assert.match(modal, /<ReviewContactEmailField[\s\S]*?identityKind=\{identityKind\}[\s\S]*?value=\{email\}[\s\S]*?touched=\{emailTouched\}[\s\S]*?\/>/);
    assert.match(modal, /onBlur=\{\(\) => setEmailTouched\(true\)\}/);
  });
  test('the field is reset when the card opens again', () => {
    assert.match(modal, /setEmail\(""\)/);
    assert.match(modal, /setEmailTouched\(false\)/);
  });
  test('the card, the prompt host and About all send the payload as it is', () => {
    assert.match(modal, /submitReview: \(payload: \{\s*rating: number\s*review_text: string \| null[\s\S]*?contactEmail\?: string\s*\}\)/);
    assert.match(host, /handleSubmit = useCallback\(async \(payload: \{ rating: number; review_text: string \| null; contactEmail\?: string \}\)/);
    assert.match(host, /window\.electronAPI\?\.reviewSubmit\?\.\(payload\)/);
    assert.match(about, /submitReview = useCallback\(async \(payload: \{ rating: number; review_text: string \| null; contactEmail\?: string \}\)/);
    assert.match(about, /window\.electronAPI\?\.reviewSubmit\?\.\(payload\)/);
    assert.match(types, /reviewSubmit: \(payload: \{ rating: number; review_text: string \| null; contactEmail\?: string \}\)/);
  });
  test('the address is in no log line, track or event on any of the three surfaces', () => {
    for (const [name, src] of [['ReviewModal', modal], ['ReviewPromptHost', host], ['AboutSection', about], ['ReviewContactEmailField', read('src/components/ReviewContactEmailField.tsx')], ['useReviewIdentityKind', hook]]) {
      for (const line of src.split('\n')) {
        if (/console\.|track\(|trackEvent|funnel|telemetry|posthog|localStorage|sessionStorage|writeFile/i.test(line)) {
          assert.doesNotMatch(line, /email|payload/i, `${name}: ${line.trim()}`);
        }
      }
    }
  });
  test('rendering with an address logs nothing', () => {
    const seen = [];
    const orig = {};
    for (const n of ['log', 'info', 'warn', 'error', 'debug']) { orig[n] = console[n]; console[n] = (...a) => seen.push(a.join(' ')); }
    try { render({ identityKind: 'none', value: EMAIL, touched: true }); } finally { Object.assign(console, orig); }
    assert.deepEqual(seen, []);
  });
});
