// The overlay banner for an own AI key its provider refused for good
// (overlay/ownKeyRefusedCopy.mjs). Pure; the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownKeyRefusedCopy } from '../ownKeyRefusedCopy.mjs';
import { OVERLAY_BANNER_PRIORITY } from '../overlayBannerSlots.mjs';

test('out of credit names the provider twice and points at AI Providers', () => {
  assert.deepEqual(ownKeyRefusedCopy({ provider: 'openai', reason: 'no_credit' }), {
    title: 'Your OpenAI key is out of credit',
    message: 'Natively skips it for now. Add credit with OpenAI, or change the key in AI Providers.',
    action: 'AI Providers',
    tab: 'ai-providers',
  });
});

test('a refused key says to check it', () => {
  const copy = ownKeyRefusedCopy({ provider: 'gemini', reason: 'invalid' });
  assert.equal(copy.title, 'Your Gemini key was refused');
  assert.equal(copy.message, 'Natively skips it for now. Check the key in AI Providers.');
  assert.equal(copy.tab, 'ai-providers');
});

test('nothing for no notice or an unknown provider', () => {
  assert.equal(ownKeyRefusedCopy(null), null);
  assert.equal(ownKeyRefusedCopy({ provider: 'mystery', reason: 'invalid' }), null);
});

test('strings go through t() whole, the name filled in after', () => {
  const keys = [];
  ownKeyRefusedCopy({ provider: 'claude', reason: 'no_credit' }, (s) => { keys.push(s); return s; });
  assert.ok(keys.every((k) => !k.includes('Claude')), 'the provider name is not part of a key');
  assert.ok(keys.includes('Your {{provider}} key is out of credit'));
});

test('its slot ranks right after the Pro stand-down notice', () => {
  const i = OVERLAY_BANNER_PRIORITY.indexOf('own-key-refused');
  assert.equal(OVERLAY_BANNER_PRIORITY[i - 1], 'pro-stand-down');
});
