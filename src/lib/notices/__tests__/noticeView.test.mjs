// What the server notice card decides before it draws anything
// (src/lib/notices/noticeView.mjs). Executed, not read: the card component
// (src/components/notices/) only renders what these functions return.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePayload } from '../noticeSchema.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';
import {
  prepareNotice, formatCountdown, countdownMsLeft, noticeActionRoute,
  parseColor, withAlpha, inkOn, spacingGap, SPACING_GAP, noticeIdentity, panelColor,
} from '../noticeView.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
/** A RendererNotice as main hands it over: the payload already validated once. */
function rendererNotice(mutate) {
  const raw = samplePayload();
  mutate?.(raw);
  const v = validatePayload(raw);
  assert.equal(v.ok, true, 'fixture must validate');
  return { campaignId: v.payload.campaign_id, payload: v.payload, images: { hero: PNG } };
}

// ─── prepareNotice ────────────────────────────────────────────────

test('a valid notice with every picture is drawable', () => {
  const r = prepareNotice(rendererNotice());
  assert.equal(r.ok, true);
  assert.equal(r.payload.campaign_id, 'new-year-sale-2027');
  assert.equal(r.images.hero, PNG);
});

test('the payload is validated again in the renderer: an unknown block is refused', () => {
  const n = rendererNotice();
  n.payload.message.blocks.push({ type: 'video', src: 'x' });
  const r = prepareNotice(n);
  assert.equal(r.ok, false);
  assert.match(r.error, /^unknown_block:video$/);
});

test('a notice whose campaign id does not match its payload is refused', () => {
  const n = rendererNotice();
  n.campaignId = 'some-other-campaign';
  assert.deepEqual(prepareNotice(n), { ok: false, error: 'campaign_mismatch' });
});

test('a picture the payload uses but main did not hand over is refused', () => {
  const n = rendererNotice();
  n.images = {};
  assert.deepEqual(prepareNotice(n), { ok: false, error: 'image_missing:hero' });
});

test('only data: image URLs are drawn, never a remote or script URL', () => {
  for (const bad of [
    'https://cdn.example.com/x.png',
    'http://x.test/a.png',
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/svg+xml;base64,PHN2Zz4=',
    ' data:image/png;base64,AAAA',
    'data:image/png;base64,AA AA',
  ]) {
    const n = rendererNotice();
    n.images = { hero: bad };
    assert.deepEqual(prepareNotice(n), { ok: false, error: 'image_missing:hero' }, bad);
  }
});

test('an image block picture is checked as well as the side panel', () => {
  const n = rendererNotice((p) => {
    p.images.push({ ...p.images[0], id: 'body' });
    p.message.blocks.splice(2, 0, { type: 'image', image_id: 'body', alt: '' });
  });
  assert.deepEqual(prepareNotice(n), { ok: false, error: 'image_missing:body' });
  n.images.body = 'data:image/webp;base64,UklGRg==';
  assert.equal(prepareNotice(n).ok, true);
});

test('a picture declared but used nowhere does not block the notice', () => {
  const n = rendererNotice((p) => { delete p.message.side_panel; });
  n.images = {};
  assert.equal(prepareNotice(n).ok, true);
});

test('garbage in is refused, never thrown', () => {
  assert.equal(prepareNotice(null).ok, false);
  assert.equal(prepareNotice({}).ok, false);
  assert.equal(prepareNotice({ campaignId: 'x', payload: 'nope', images: {} }).ok, false);
});

// ─── Countdown ────────────────────────────────────────────────────

test('countdown shows days, hours and minutes, and seconds in the last hour', () => {
  const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h;
  assert.equal(formatCountdown(2 * d + 4 * h + 13 * m + 59 * s), '2d 4h 13m');
  assert.equal(formatCountdown(4 * h + 5 * m), '4h 5m');
  assert.equal(formatCountdown(12 * m + 30 * s), '12m 30s');
  assert.equal(formatCountdown(0), '0m 0s');
  assert.equal(formatCountdown(-5000), '0m 0s');
  assert.equal(formatCountdown(Number.NaN), '0m 0s');
});

test('countdown stops at zero', () => {
  const to = '2027-01-03T00:00:00Z';
  assert.equal(countdownMsLeft(to, Date.parse(to) - 1500), 1500);
  assert.equal(countdownMsLeft(to, Date.parse(to) + 10_000), 0);
  assert.equal(countdownMsLeft('not a date', 0), 0);
});

// ─── Buttons ──────────────────────────────────────────────────────

test('button actions route to a link, a Settings tab or the update card', () => {
  assert.deepEqual(noticeActionRoute({ type: 'open_url', url: 'https://heynatively.com/sale' }),
    { kind: 'url', url: 'https://heynatively.com/sale' });
  assert.deepEqual(noticeActionRoute({ type: 'open_app', target: 'plans' }), { kind: 'settings', tab: 'plans' });
  assert.deepEqual(noticeActionRoute({ type: 'open_app', target: 'settings:audio' }), { kind: 'settings', tab: 'audio' });
  assert.deepEqual(noticeActionRoute({ type: 'open_app', target: 'update' }), { kind: 'update' });
});

test('an action the schema would not pass routes nowhere', () => {
  assert.equal(noticeActionRoute({ type: 'open_url', url: 'http://x.test' }), null);
  assert.equal(noticeActionRoute({ type: 'open_app', target: 'settings:nope' }), null);
  assert.equal(noticeActionRoute({ type: 'run', cmd: 'x' }), null);
  assert.equal(noticeActionRoute(null), null);
});

// ─── Colours ──────────────────────────────────────────────────────

test('validated colours parse; anything else does not', () => {
  assert.deepEqual(parseColor('#0B1020'), { r: 11, g: 16, b: 32, a: 1 });
  assert.deepEqual(parseColor('#FFFFFF80'), { r: 255, g: 255, b: 255, a: 128 / 255 });
  assert.deepEqual(parseColor('rgba(255, 255, 255, 0.66)'), { r: 255, g: 255, b: 255, a: 0.66 });
  assert.equal(parseColor('red'), null);
  assert.equal(parseColor('url(javascript:x)'), null);
  assert.equal(parseColor('#fff'), null);
});

test('withAlpha scales the colour alpha and falls back to the given colour', () => {
  assert.equal(withAlpha('#0B1020', 0.5), 'rgba(11,16,32,0.5)');
  assert.equal(withAlpha('rgba(255,255,255,0.66)', 0.5), 'rgba(255,255,255,0.33)');
  assert.equal(withAlpha('bogus', 0.5), 'bogus');
});

test('text on a coloured fill is dark on light fills and white on dark fills', () => {
  assert.equal(inkOn('#FFFFFF'), '#0B1020');
  assert.equal(inkOn('#F7F8FC'), '#0B1020');
  assert.equal(inkOn('#000000'), '#FFFFFF');
  assert.equal(inkOn('#6B5BD6'), '#FFFFFF');
  assert.equal(inkOn('#A99BFF'), '#0B1020');
  assert.equal(inkOn('bogus'), '#FFFFFF');
});

// ─── Spacing ──────────────────────────────────────────────────────

test('spacing maps to fixed gaps, growing from compact to roomy', () => {
  assert.ok(SPACING_GAP.compact < SPACING_GAP.normal && SPACING_GAP.normal < SPACING_GAP.roomy);
  assert.equal(spacingGap('roomy'), SPACING_GAP.roomy);
  assert.equal(spacingGap('nope'), SPACING_GAP.normal);
});

// ─── Identity (App skips re-renders for an unchanged notice) ──────

test('the same campaign with the same pictures has the same identity', () => {
  const a = rendererNotice();
  const b = rendererNotice();
  assert.equal(noticeIdentity(a), noticeIdentity(b));
  assert.equal(noticeIdentity(null), noticeIdentity(null));
});

test('another campaign, another picture set, or none changes the identity', () => {
  const a = rendererNotice();
  const other = { ...rendererNotice(), campaignId: 'another-campaign-1' };
  const morePics = { ...rendererNotice(), images: { hero: PNG, body: PNG } };
  const noPics = { ...rendererNotice(), images: {} };
  const ids = [a, other, morePics, noPics, null].map(noticeIdentity);
  assert.equal(new Set(ids).size, ids.length);
});

test('picture order does not matter', () => {
  const x = { ...rendererNotice(), images: { a: PNG, b: PNG } };
  const y = { ...rendererNotice(), images: { b: PNG, a: PNG } };
  assert.equal(noticeIdentity(x), noticeIdentity(y));
});

test('finding 4: an edited message of the same campaign (new version) changes the identity', () => {
  const a = { ...rendererNotice(), version: 'AAAAAAAAAAAAAAAA' };
  const edited = { ...rendererNotice(), version: 'BBBBBBBBBBBBBBBB' };
  assert.notEqual(noticeIdentity(a), noticeIdentity(edited));
  assert.equal(noticeIdentity(a), noticeIdentity({ ...rendererNotice(), version: 'AAAAAAAAAAAAAAAA' }), 'the same version read again is the same notice');
});

test('item 18: a color side panel may give a second colour for the dark theme', () => {
  const p = samplePayload();
  p.message.side_panel = { kind: 'color', color: '#E8E4FF', color_dark: '#2A2550' };
  const v = validatePayload(p);
  assert.equal(v.ok, true);
  const panel = v.payload.message.side_panel;
  assert.equal(panelColor(panel, 'light'), '#E8E4FF');
  assert.equal(panelColor(panel, 'dark'), '#2A2550');
  // without color_dark, one colour for both themes, as before
  const one = { kind: 'color', color: '#6B5BD6' };
  assert.equal(panelColor(one, 'light'), '#6B5BD6');
  assert.equal(panelColor(one, 'dark'), '#6B5BD6');
  assert.equal(panelColor({ kind: 'image', image_id: 'hero' }, 'dark'), null);
  assert.equal(panelColor(undefined, 'dark'), null);
  // the close button's ink follows the fill of the theme
  assert.equal(inkOn(panelColor(panel, 'light')), inkOn('#E8E4FF'));
  assert.equal(inkOn(panelColor(panel, 'dark')), inkOn('#2A2550'));
});
