// Unlimited's daily fair-use limit (natively-api lib/dailySttCap.js) arrives as
// transcription_quota_exceeded with its own message. The generic quota wording
// ("for this period") would send the user looking at a monthly allowance they
// have not used up; this says what happened and when it comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categorizeSttError } from '../sttErrorMapper.ts';

test('the daily fair-use refusal reads as Daily Limit Reached', () => {
  // NativelyProSTT's nativelyProServerError joins code and message like this.
  const raw = 'transcription_quota_exceeded: Daily fair-use limit reached: 8 meeting hours in 24 hours. It frees up as earlier meetings age out.';
  const r = categorizeSttError(raw);
  assert.equal(r.title, 'Daily Limit Reached');
  assert.equal(r.category, 'quota');
  assert.match(r.body, /8 meeting hours in any 24 hours/);
});

test('the monthly refusal keeps its wording', () => {
  assert.equal(categorizeSttError('transcription_quota_exceeded').title, 'Transcription Limit Reached');
});
