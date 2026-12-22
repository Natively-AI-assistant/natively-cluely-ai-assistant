// 2026-12-21: more layout choices a notice may ask for, all optional and all
// checked at signing (validatePayload is what sign.mjs runs): a size on every
// text block, a heading weight, spaced capitals on the eyebrow, the side
// panel's position, and a `dismiss` button action that only closes the card.
// Schema 1 grew in place (no installed app had notices yet). No platform input.

import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePayload } from '../noticeSchema.mjs';
import { noticeActionRoute, gapAfter, GAP_AFTER, SPACING_GAP } from '../noticeView.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';

const block = (p, type) => p.message.blocks.find((b) => b.type === type);
function withBlock(type, extra) {
  const p = samplePayload();
  if (type === 'text') p.message.blocks.splice(2, 0, { type: 'text', text: 'Body copy.' });
  Object.assign(block(p, type), extra);
  return p;
}
const accepted = (p) => {
  const r = validatePayload(p);
  assert.equal(r.ok, true, r.error);
  return r.payload;
};
const refused = (p, error) => assert.deepEqual(validatePayload(p), { ok: false, error });
const at = (p, type) => `message.blocks[${p.message.blocks.findIndex((b) => b.type === type)}]`;

test('size on eyebrow, text, list, price and countdown: sm, md or lg; anything else refuses the message', () => {
  for (const type of ['eyebrow', 'text', 'list', 'price', 'countdown']) {
    for (const size of ['sm', 'md', 'lg']) {
      assert.equal(block(accepted(withBlock(type, { size })), type).size, size, `${type} ${size}`);
    }
    for (const bad of ['xl', 'MD', '', 12, null]) {
      const p = withBlock(type, { size: bad });
      refused(p, `invalid:${at(p, type)}.size`);
    }
    // absent stays absent: the renderer's 'md'
    assert.equal('size' in block(accepted(withBlock(type, {})), type), false);
  }
});

test('heading keeps md, lg and xl, and takes a weight: light or bold', () => {
  for (const size of ['md', 'lg', 'xl']) assert.equal(block(accepted(withBlock('heading', { size })), 'heading').size, size);
  const sm = withBlock('heading', { size: 'sm' });
  refused(sm, `invalid:${at(sm, 'heading')}.size`);
  for (const weight of ['light', 'bold']) {
    assert.equal(block(accepted(withBlock('heading', { weight })), 'heading').weight, weight);
  }
  for (const bad of ['Bold', 'regular', 700, true]) {
    const p = withBlock('heading', { weight: bad });
    refused(p, `invalid:${at(p, 'heading')}.weight`);
  }
  assert.equal('weight' in block(accepted(withBlock('heading', {})), 'heading'), false, 'absent = light, in the renderer');
});

test('eyebrow caps: true gives spaced capitals; false is the default; anything else refuses', () => {
  assert.equal(block(accepted(withBlock('eyebrow', { caps: true })), 'eyebrow').caps, true);
  assert.equal('caps' in block(accepted(withBlock('eyebrow', { caps: false })), 'eyebrow'), false);
  assert.equal('caps' in block(accepted(withBlock('eyebrow', {})), 'eyebrow'), false);
  for (const bad of ['true', 1, null]) {
    const p = withBlock('eyebrow', { caps: bad });
    refused(p, `invalid:${at(p, 'eyebrow')}.caps`);
  }
});

test('side_panel position: right (the default, not stored) or left, for both panel kinds', () => {
  const img = (position) => { const p = samplePayload(); p.message.side_panel.position = position; return p; };
  assert.deepEqual(accepted(img('left')).message.side_panel, { kind: 'image', image_id: 'hero', position: 'left' });
  assert.deepEqual(accepted(img('right')).message.side_panel, { kind: 'image', image_id: 'hero' });
  assert.deepEqual(accepted(img(undefined)).message.side_panel, { kind: 'image', image_id: 'hero' });
  for (const bad of ['top', 'LEFT', '', 0]) refused(img(bad), 'invalid:message.side_panel.position');
  const color = samplePayload();
  color.message.side_panel = { kind: 'color', color: '#E6E3FA', color_dark: '#2B2747', position: 'left' };
  assert.deepEqual(accepted(color).message.side_panel, { kind: 'color', color: '#E6E3FA', color_dark: '#2B2747', position: 'left' });
  // no panel at all is still the full-width card
  const none = samplePayload();
  delete none.message.side_panel;
  assert.equal('side_panel' in accepted(none).message, false);
});

test('a dismiss button: { type: "dismiss" } is accepted, extra fields dropped; its route only closes', () => {
  const p = samplePayload();
  const later = block(p, 'buttons').items[1];
  later.action = { type: 'dismiss', url: 'https://heynatively.com/' };
  const out = block(accepted(p), 'buttons').items[1];
  assert.deepEqual(out.action, { type: 'dismiss' });
  assert.deepEqual(noticeActionRoute(out.action), { kind: 'dismiss' });
  // other actions route as before
  assert.deepEqual(noticeActionRoute({ type: 'open_app', target: 'plans' }), { kind: 'settings', tab: 'plans' });
  later.action = { type: 'close' };
  refused(p, 'invalid:message.blocks[5].items[1].action.type');
});

test('2026-12-22: countdown caps, like the eyebrow: true only; absent or false = the plain label', () => {
  assert.equal(block(accepted(withBlock('countdown', { caps: true })), 'countdown').caps, true);
  assert.equal('caps' in block(accepted(withBlock('countdown', { caps: false })), 'countdown'), false);
  assert.equal('caps' in block(accepted(withBlock('countdown', {})), 'countdown'), false);
  for (const bad of ['yes', 0, null, {}]) {
    const p = withBlock('countdown', { caps: bad });
    refused(p, `invalid:${at(p, 'countdown')}.caps`);
  }
});

test('2026-12-22: the space between blocks keeps the toasters\' rhythm: more under the eyebrow and the heading', () => {
  for (const s of ['compact', 'normal', 'roomy']) {
    assert.equal(gapAfter('text', s), SPACING_GAP[s]);
    assert.equal(gapAfter('eyebrow', s), GAP_AFTER.eyebrow[s]);
    assert.equal(gapAfter('heading', s), GAP_AFTER.heading[s]);
    assert.ok(GAP_AFTER.eyebrow[s] > GAP_AFTER.heading[s] && GAP_AFTER.heading[s] > SPACING_GAP[s], s);
  }
  // normal: 20 under the eyebrow, 16 under the heading (the toasters: 22, 16 to 20)
  assert.deepEqual([gapAfter('eyebrow', 'normal'), gapAfter('heading', 'normal'), gapAfter('list', 'normal')], [20, 16, 12]);
  // an unknown spacing reads as normal; inherited names are not table rows
  assert.equal(gapAfter('eyebrow', 'nonsense'), 20);
  assert.equal(gapAfter('toString', 'normal'), 12);
});
