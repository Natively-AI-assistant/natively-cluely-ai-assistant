// The next delivery day and its order deadline, worked out in code (2026-12-21). Fixed delivery weekdays with a lead
// time of N working days; weekends are not working days. NATIVELY_DELIVERY_SLOT=0 turns it off. Calendar arithmetic
// only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/DeliverySlot2026_12_21.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { deliverySlotNote } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/deliverySlot.js')).href);
const SHEET = '- Delivery days in St Elizabeth: Tuesdays and Fridays. Orders must be in by 12:00 at least two working days before the delivery day (working days: Monday to Friday).';
const now = new Date(2027, 2, 11, 10, 0); // Thursday 11 March 2027, 10:00

describe('the next delivery day', () => {
  test('Friday is too soon (needed Wednesday), so Tuesday, ordered by Friday noon', () => {
    const note = deliverySlotNote({ question: 'If we order today, when does it come?', heard: true, material: SHEET, now });
    assert.match(note, /first delivery an order placed now can make is Tuesday 16 March 2027; the order must be in by Friday 12 March 2027 at 12:00\./);
    assert.match(note, /Friday 12 March 2027 would have needed the order by Wednesday 10 March 2027 at 12:00, already past/);
  });
  test('the deadline today, before the cut-off, is marked as today', () => {
    const note = deliverySlotNote({ question: 'When can you deliver?', heard: true, material: SHEET, now: new Date(2027, 2, 10, 9, 0) });
    assert.match(note, /Friday 12 March 2027; the order must be in by Wednesday 10 March 2027 at 12:00 \(today\)/);
  });
  test('not without a delivery question, with a holiday in the line, from a conversation line, or switched off', () => {
    assert.equal(deliverySlotNote({ question: 'How much is the grower feed?', heard: true, material: SHEET, now }), '');
    assert.equal(deliverySlotNote({ question: 'If we order today, when does it come?', heard: true, material: SHEET + ' Closed on public holidays.', now }), '');
    assert.equal(deliverySlotNote({ question: 'If we order today, when does it come?', heard: true, material: 'Assistant: deliveries run Tuesdays and Fridays, two working days before.', now }), '');
    const before = process.env.NATIVELY_DELIVERY_SLOT; process.env.NATIVELY_DELIVERY_SLOT = '0';
    try { assert.equal(deliverySlotNote({ question: 'If we order today, when does it come?', heard: true, material: SHEET, now }), ''); } finally { if (before === undefined) delete process.env.NATIVELY_DELIVERY_SLOT; else process.env.NATIVELY_DELIVERY_SLOT = before; }
  });
});
