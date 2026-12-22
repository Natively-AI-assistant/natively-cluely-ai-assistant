// 2026-12-22: each theme's palette must suit its theme. The buttons and the X
// use fixed theme inks, so a light-theme palette with a dark background (or a
// dark-theme one with a light background) would leave them unreadable. The app
// draws such a palette as that theme's DEFAULT_STYLE palette; signing refuses
// it with the reason. Text, muted and accent are held to a contrast too.
// No platform input.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { validatePayload, paletteProblem, PALETTE_LIMITS, DEFAULT_STYLE } from '../noticeSchema.mjs';
import { buildEnvelope } from '../../../../scripts/notices/sign.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';

const withStyle = (style) => { const p = samplePayload(); p.message.style = style; return p; };
const app = (style) => validatePayload(withStyle(style)).payload.message.style;
const signing = (style) => validatePayload(withStyle(style), { strictStyle: true });

test('the limits, and the default palettes meet them', () => {
  assert.deepEqual({ ...PALETTE_LIMITS }, { lightBackgroundMin: 0.4, darkBackgroundMax: 0.08, text: 4.5, muted: 4.5, accent: 3 });
  assert.equal(paletteProblem(DEFAULT_STYLE.light, 'light'), null);
  assert.equal(paletteProblem(DEFAULT_STYLE.dark, 'dark'), null);
  assert.equal(signing({}).ok, true, 'a payload with no style signs');
});

test('a dark background on the light theme: the app draws the default light palette, signing refuses', () => {
  const style = { light: { background: '#1C1C1E', text: '#F2F2F4' }, dark: { background: '#101014' } };
  const s = app(style);
  assert.deepEqual(s.light, { ...DEFAULT_STYLE.light }, 'the whole light palette, not only the background');
  assert.equal(s.dark.background, '#101014', 'the other theme is untouched');
  const r = signing(style);
  assert.equal(r.ok, false);
  assert.match(r.error, /^invalid:message\.style\.light\.background \(too dark for the light theme: luminance 0\.01, needs 0\.40 or more\)$/);
});

test('a light background on the dark theme: the app draws the default dark palette, signing refuses', () => {
  const style = { dark: { background: '#F7F8FC', text: '#0B1020', muted: 'rgba(11,16,32,0.7)' } };
  assert.deepEqual(app(style).dark, { ...DEFAULT_STYLE.dark });
  assert.match(signing(style).error, /^invalid:message\.style\.dark\.background \(too light for the dark theme: luminance 0\.9\d, needs 0\.08 or less\)$/);
});

test('mid tones sit on the right side of the bounds', () => {
  // (the default accent is too pale on a grey this deep, so this palette brings its own)
  assert.equal(signing({ light: { background: '#BBBBBB', accent: '#3F2FA8' } }).ok, true, 'luminance 0.50');
  assert.match(signing({ light: { background: '#BBBBBB' } }).error, /light\.accent /, 'the background passes; the default accent does not');
  assert.match(signing({ light: { background: '#999999' } }).error, /light\.background \(too dark/, 'luminance 0.32');
  assert.equal(signing({ dark: { background: '#3A3A3C' } }).ok, true, 'luminance 0.04');
  assert.match(signing({ dark: { background: '#5A5A5A' } }).error, /dark\.background \(too light/, 'luminance 0.10');
});

test('a background with alpha is judged over the theme\'s default background', () => {
  // white at 6 % over #1C1C1E stays dark
  assert.equal(app({ dark: { background: '#FFFFFF10' } }).dark.background, '#FFFFFF10');
  // black at 75 % over #F7F8FC is dark
  assert.deepEqual(app({ light: { background: '#000000C0' } }).light, { ...DEFAULT_STYLE.light });
});

test('text, muted and accent need their contrast on the background', () => {
  const cases = [
    [{ light: { text: '#BBBBBB' } }, /^invalid:message\.style\.light\.text \(contrast 1\.\d:1 on the light background, needs 4\.5:1\)$/],
    [{ light: { muted: 'rgba(11,16,32,0.3)' } }, /^invalid:message\.style\.light\.muted \(contrast \d\.\d:1 on the light background, needs 4\.5:1\)$/],
    [{ light: { accent: '#FFD60A' } }, /^invalid:message\.style\.light\.accent \(contrast 1\.\d:1 on the light background, needs 3:1\)$/],
    [{ dark: { text: '#3A3A3C' } }, /^invalid:message\.style\.dark\.text /],
    [{ dark: { muted: 'rgba(255,255,255,0.2)' } }, /^invalid:message\.style\.dark\.muted /],
  ];
  for (const [style, error] of cases) {
    assert.match(signing(style).error, error, JSON.stringify(style));
    const mode = Object.keys(style)[0];
    assert.deepEqual(app(style)[mode], { ...DEFAULT_STYLE[mode] }, `app falls back: ${JSON.stringify(style)}`);
  }
});

test('a readable custom palette is kept and signs', () => {
  const style = {
    light: { background: '#FFF4E5', text: '#2B1A00', muted: 'rgba(43,26,0,0.72)', accent: '#B54708' },
    dark: { background: '#1A1206', text: '#FFF4E5', muted: 'rgba(255,244,229,0.7)', accent: '#FDB022' },
  };
  assert.equal(signing(style).ok, true, signing(style).error);
  const s = app(style);
  assert.deepEqual(s.light, style.light);
  assert.deepEqual(s.dark, style.dark);
});

test('sign.mjs refuses an unreadable palette, naming the field and the reason', () => {
  const pem = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const payload = withStyle({ light: { background: '#1C1C1E' } });
  assert.throws(
    () => buildEnvelope({ payload, privateKeyPem: pem, keyId: 'abcd1234abcd1234' }),
    /invalid payload: invalid:message\.style\.light\.background \(too dark for the light theme/,
  );
  // the app, opening a payload signed before this rule, draws it with the default light palette
  assert.equal(validatePayload(payload).ok, true);
});
