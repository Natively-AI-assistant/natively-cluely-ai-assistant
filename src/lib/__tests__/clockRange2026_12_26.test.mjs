import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockRange, clockTime } from '../clockRange.mjs';

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute);
const plain = (text) => text.replace(/[\u2009\u202f\u00a0]/g, ' ');

test('a meeting over midnight shows its times, not two dates', () => {
  assert.equal(plain(clockRange(at(25, 23, 30), at(26, 0, 30))), '11:30 pm – 12:30 am');
  assert.equal(plain(clockRange(at(29, 23), at(30, 0))), '11:00 pm – 12:00 am');
});

test('every other meeting reads as before', () => {
  const f = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  for (let hour = 0; hour < 22; hour++) for (const minutes of [15, 45, 90]) {
    const start = at(28, hour, 15); const end = new Date(+start + minutes * 60_000);
    assert.equal(clockRange(start, end), f.formatRange(start, end).toLowerCase());
  }
  assert.equal(plain(clockTime(at(28, 14, 25))), '2:25 pm');
  assert.equal(plain(clockRange(at(28, 14, 25), null)), '2:25 pm');
  assert.equal(plain(clockRange(at(28, 14, 25), at(28, 14, 25))), '2:25 pm');
});
