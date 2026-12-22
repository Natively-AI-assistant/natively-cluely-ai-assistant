// 2026-12-21: the development-only picture folder (NATIVELY_NOTICES_IMAGE_BASE).
// Packaged apps always use NOTICE_IMAGE_BASE; an unpackaged run may point at a
// local mock. The schema takes a loopback http picture address, and the
// envelope check still refuses it unless the run trusts that folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { noticeImageBase, isAllowedImageBase } from '../noticeImageBase.mjs';
import { NOTICE_IMAGE_BASE } from '../noticeKeys.mjs';
import { validatePayload } from '../noticeSchema.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';

const LOCAL = 'http://127.0.0.1:4555/notice-images/';

test('a packaged app ignores NATIVELY_NOTICES_IMAGE_BASE', () => {
  assert.equal(noticeImageBase({ packaged: true, env: { NATIVELY_NOTICES_IMAGE_BASE: LOCAL } }), NOTICE_IMAGE_BASE);
  assert.equal(noticeImageBase({ packaged: true, env: { NATIVELY_NOTICES_IMAGE_BASE: 'https://cdn.example.com/x/' } }), NOTICE_IMAGE_BASE);
  // anything but an explicit false counts as packaged (fail closed)
  assert.equal(noticeImageBase({ packaged: undefined, env: { NATIVELY_NOTICES_IMAGE_BASE: LOCAL } }), NOTICE_IMAGE_BASE);
});

test('a development run uses the override when it is https or on this machine', () => {
  assert.equal(noticeImageBase({ packaged: false, env: { NATIVELY_NOTICES_IMAGE_BASE: LOCAL } }), LOCAL);
  assert.equal(noticeImageBase({ packaged: false, env: { NATIVELY_NOTICES_IMAGE_BASE: ` ${LOCAL} ` } }), LOCAL);
  assert.equal(noticeImageBase({ packaged: false, env: { NATIVELY_NOTICES_IMAGE_BASE: 'http://localhost:9/i/' } }), 'http://localhost:9/i/');
  assert.equal(noticeImageBase({ packaged: false, env: {} }), NOTICE_IMAGE_BASE, 'unset: the bucket');
  for (const bad of ['http://example.com/i/', 'http://10.0.0.2/i/', 'http://127.0.0.1:4555/no-slash', 'http://u:p@127.0.0.1/i/', 'http://127.0.0.1/i/?q=1', 'file:///tmp/', 'junk']) {
    assert.equal(isAllowedImageBase(bad), false, bad);
    assert.equal(noticeImageBase({ packaged: false, env: { NATIVELY_NOTICES_IMAGE_BASE: bad } }), NOTICE_IMAGE_BASE, bad);
  }
});

test('the schema takes a loopback http picture, never another http host, and links stay https', () => {
  const ok = samplePayload(); ok.images[0].url = `${LOCAL}${'a'.repeat(64)}.png`;
  assert.equal(validatePayload(ok).ok, true);
  for (const url of [`http://example.com/${'a'.repeat(64)}.png`, `http://192.168.0.2/${'a'.repeat(64)}.png`, 'http://u:p@127.0.0.1/a.png', 'http://127.0.0.1:443/a b.png']) {
    const p = samplePayload(); p.images[0].url = url;
    assert.equal(validatePayload(p).ok, false, url);
  }
  const link = samplePayload();
  link.message.blocks.at(-1).items[0].action = { type: 'open_url', url: 'http://127.0.0.1:4555/' };
  assert.equal(validatePayload(link).ok, false, 'a button link is https only');
});
