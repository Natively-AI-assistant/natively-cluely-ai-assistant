import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { buildRequest, sniffImageType, MAX_IMAGE_BYTES } from '../notices/notice.mjs';

const ENV = { NATIVELY_ADMIN_SECRET: 's3cret-value', NATIVELY_API_URL: 'https://api.example.test' };

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'notices-cli-'));
}
// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

describe('buildRequest: status', () => {
  test('status abc live posts the status with the admin header', () => {
    const r = buildRequest('status', ['abc', 'live'], ENV);
    assert.equal(r.method, 'POST');
    assert.equal(r.url, 'https://api.example.test/admin/notices/abc/status');
    assert.equal(r.headers['x-admin-secret'], 's3cret-value');
    assert.deepEqual(JSON.parse(r.body), { status: 'live' });
  });

  test('refuses a status the server does not know', () => {
    assert.throws(() => buildRequest('status', ['abc', 'launched'], ENV), /draft, test, live or stopped/);
  });

  test('refuses an id that could change the path', () => {
    assert.throws(() => buildRequest('status', ['../settings', 'live'], ENV), /id/);
    assert.throws(() => buildRequest('status', ['a/b', 'live'], ENV), /id/);
  });
});

describe('buildRequest: environment', () => {
  test('refuses when NATIVELY_ADMIN_SECRET is unset or empty', () => {
    assert.throws(() => buildRequest('list', [], { NATIVELY_API_URL: ENV.NATIVELY_API_URL }), /NATIVELY_ADMIN_SECRET/);
    assert.throws(() => buildRequest('list', [], { ...ENV, NATIVELY_ADMIN_SECRET: '  ' }), /NATIVELY_ADMIN_SECRET/);
  });

  test('defaults the API address to https://api.natively.software', () => {
    const r = buildRequest('list', [], { NATIVELY_ADMIN_SECRET: 'x' });
    assert.equal(r.url, 'https://api.natively.software/admin/notices');
    assert.equal(r.method, 'GET');
    assert.equal(r.body, null);
  });

  test('trailing slashes on the address do not double up', () => {
    const r = buildRequest('list', [], { ...ENV, NATIVELY_API_URL: 'https://api.example.test//' });
    assert.equal(r.url, 'https://api.example.test/admin/notices');
  });

  test('plain http only for this machine, so the secret never crosses a network in clear', () => {
    assert.throws(() => buildRequest('list', [], { ...ENV, NATIVELY_API_URL: 'http://api.example.test' }), /https/);
    assert.equal(buildRequest('list', [], { ...ENV, NATIVELY_API_URL: 'http://127.0.0.1:8080' }).url, 'http://127.0.0.1:8080/admin/notices');
    assert.equal(buildRequest('list', [], { ...ENV, NATIVELY_API_URL: 'http://localhost:8080' }).url, 'http://localhost:8080/admin/notices');
  });

  test('an unknown command is refused', () => {
    assert.throws(() => buildRequest('delete', ['abc'], ENV), /unknown command/);
  });
});

describe('buildRequest: read commands', () => {
  test('count and stats', () => {
    assert.equal(buildRequest('count', ['abc'], ENV).url, 'https://api.example.test/admin/notices/abc/audience-count');
    assert.equal(buildRequest('stats', ['abc'], ENV).url, 'https://api.example.test/admin/notices/abc/stats');
    assert.equal(buildRequest('stats', ['abc'], ENV).method, 'GET');
  });

  test('missing id is refused', () => {
    assert.throws(() => buildRequest('count', [], ENV), /id/);
  });
});

describe('buildRequest: create and update', () => {
  test('create makes a draft, --test makes a test', () => {
    const d = scratch();
    const env = path.join(d, 'envelope.json');
    const aud = path.join(d, 'audience.json');
    fs.writeFileSync(env, JSON.stringify({ v: 1, key_id: 'k', payload: '{}', sig: 'x' }));
    fs.writeFileSync(aud, JSON.stringify({ platforms: ['darwin'] }));
    const draft = buildRequest('create', [env, aud], ENV);
    assert.equal(draft.method, 'POST');
    assert.equal(draft.url, 'https://api.example.test/admin/notices');
    assert.deepEqual(JSON.parse(draft.body), { envelope: { v: 1, key_id: 'k', payload: '{}', sig: 'x' }, audience: { platforms: ['darwin'] }, status: 'draft' });
    const test_ = buildRequest('create', [env, aud, '--test'], ENV);
    assert.equal(JSON.parse(test_.body).status, 'test');
  });

  test('create refuses a file that is not a JSON object', () => {
    const d = scratch();
    const env = path.join(d, 'envelope.json');
    const aud = path.join(d, 'audience.json');
    fs.writeFileSync(env, '[1]');
    fs.writeFileSync(aud, '{}');
    assert.throws(() => buildRequest('create', [env, aud], ENV), /envelope/);
    fs.writeFileSync(env, '{}');
    fs.writeFileSync(aud, 'not json');
    assert.throws(() => buildRequest('create', [env, aud], ENV), /audience/);
  });

  test('update sends only what it is given, and needs at least one', () => {
    const d = scratch();
    const aud = path.join(d, 'audience.json');
    fs.writeFileSync(aud, JSON.stringify({ countries: ['DE'] }));
    const r = buildRequest('update', ['abc', '--audience', aud], ENV);
    assert.equal(r.method, 'PUT');
    assert.equal(r.url, 'https://api.example.test/admin/notices/abc');
    assert.deepEqual(JSON.parse(r.body), { audience: { countries: ['DE'] } });
    assert.throws(() => buildRequest('update', ['abc'], ENV), /--envelope or --audience/);
  });
});

describe('buildRequest: settings', () => {
  test('maps the flags to the server field names', () => {
    const r = buildRequest('settings', ['--interval-s', '7200', '--gap-h', '48'], ENV);
    assert.equal(r.method, 'PUT');
    assert.equal(r.url, 'https://api.example.test/admin/notices/settings');
    assert.deepEqual(JSON.parse(r.body), { next_check_after_s: 7200, global_gap_hours: 48 });
  });

  test('one flag alone is fine; none is refused', () => {
    assert.deepEqual(JSON.parse(buildRequest('settings', ['--gap-h', '24'], ENV).body), { global_gap_hours: 24 });
    assert.throws(() => buildRequest('settings', [], ENV), /--interval-s or --gap-h/);
  });

  test('values outside the server range are refused here', () => {
    assert.throws(() => buildRequest('settings', ['--interval-s', '3599'], ENV), /3600/);
    assert.throws(() => buildRequest('settings', ['--interval-s', '604801'], ENV), /604800/);
    assert.throws(() => buildRequest('settings', ['--gap-h', '0'], ENV), /720/);
    assert.throws(() => buildRequest('settings', ['--gap-h', '721'], ENV), /720/);
    assert.throws(() => buildRequest('settings', ['--gap-h', '1.5'], ENV), /whole number/);
    assert.throws(() => buildRequest('settings', ['--gap-h', 'soon'], ENV), /whole number/);
  });
});

describe('buildRequest: upload-image', () => {
  test('reads the file, sniffs the type from the bytes, ignores the extension', () => {
    const d = scratch();
    const f = path.join(d, 'hero.jpg'); // wrong extension on purpose
    fs.writeFileSync(f, PNG);
    const r = buildRequest('upload-image', [f], ENV);
    assert.equal(r.method, 'POST');
    assert.equal(r.url, 'https://api.example.test/admin/notices/images');
    const body = JSON.parse(r.body);
    assert.equal(body.content_type, 'image/png');
    assert.deepEqual(Buffer.from(body.content_base64, 'base64'), PNG);
  });

  test('refuses other types (gif, svg, text) by their bytes', () => {
    const d = scratch();
    const gif = path.join(d, 'a.png');
    fs.writeFileSync(gif, Buffer.from('GIF89a......'));
    assert.throws(() => buildRequest('upload-image', [gif], ENV), /PNG, JPEG or WebP/);
    const svg = path.join(d, 'b.svg');
    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.throws(() => buildRequest('upload-image', [svg], ENV), /PNG, JPEG or WebP/);
  });

  test('refuses a file over 1 MiB', () => {
    const d = scratch();
    const big = path.join(d, 'big.png');
    fs.writeFileSync(big, Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]));
    assert.throws(() => buildRequest('upload-image', [big], ENV), /1 MiB/);
  });

  test('sniffImageType knows the three types', () => {
    assert.equal(sniffImageType(PNG), 'image/png');
    assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
    assert.equal(sniffImageType(webp), 'image/webp');
    assert.equal(sniffImageType(Buffer.from('RIFF....WAVEfmt ')), null);
    assert.equal(sniffImageType(Buffer.alloc(0)), null);
  });
});

describe('the secret stays out of everything the CLI could print', () => {
  test('error messages never contain the secret', () => {
    const secret = crypto.randomBytes(12).toString('hex');
    const env = { NATIVELY_ADMIN_SECRET: secret, NATIVELY_API_URL: 'http://evil.example.test' };
    try {
      buildRequest('list', [], env);
      assert.fail('should throw');
    } catch (e) {
      assert.ok(!String(e.message).includes(secret));
    }
  });
});

test('item 6: stats leaves test events out unless --include-test', () => {
  const plain = buildRequest('stats', ['campaign-aaaa'], ENV);
  assert.equal(plain.url, 'https://api.example.test/admin/notices/campaign-aaaa/stats');
  const all = buildRequest('stats', ['campaign-aaaa', '--include-test'], ENV);
  assert.equal(all.url, 'https://api.example.test/admin/notices/campaign-aaaa/stats?include_test=1');
  assert.equal(all.method, 'GET');
  assert.throws(() => buildRequest('stats', ['campaign-aaaa', '--everything'], ENV));
  assert.equal(buildRequest('count', ['campaign-aaaa'], ENV).url, 'https://api.example.test/admin/notices/campaign-aaaa/audience-count');
});
