import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMockServer } from '../notices/mockServer.mjs';

const FIXTURE = new URL('../../src/lib/notices/__tests__/fixtures/envelope-v1.json', import.meta.url);

describe('mock notices server', () => {
  let dir; let server; let base; const logged = [];
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-mock-'));
    fs.copyFileSync(FIXTURE, path.join(dir, 'a.json'));
    server = createMockServer({ envelopesDir: dir, log: (l) => logged.push(l) });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));

  test('200 with the envelopes, then 304 on the same ETag', async () => {
    const first = await fetch(`${base}/v1/notices`);
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.match(etag, /^"[0-9a-f]{32}"$/);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache');
    const body = await first.json();
    assert.equal(body.v, 1);
    assert.equal(body.campaigns.length, 1);
    assert.equal(body.next_check_after_s, 3600);
    assert.equal(body.global_gap_hours, 24);

    const second = await fetch(`${base}/v1/notices`, { headers: { 'if-none-match': etag } });
    assert.equal(second.status, 304);
    assert.equal(second.headers.get('etag'), etag);
    assert.equal(second.headers.get('x-next-check-after'), '3600');
    assert.equal(second.headers.get('x-global-gap-hours'), '24');
  });

  test('a changed folder changes the ETag', async () => {
    const etag = (await fetch(`${base}/v1/notices`)).headers.get('etag');
    const extra = path.join(dir, 'b.json');
    fs.copyFileSync(FIXTURE, extra);
    const after2 = await fetch(`${base}/v1/notices`, { headers: { 'if-none-match': etag } });
    assert.equal(after2.status, 200);
    assert.equal((await after2.json()).campaigns.length, 2);
    fs.rmSync(extra);
  });

  test('events are accepted and logged; junk is refused', async () => {
    const ok = await fetch(`${base}/v1/notices/events`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [{ event: 'shown', campaign_id: 'x' }] }),
    });
    assert.equal(ok.status, 202);
    assert.equal(logged.at(-1).count, 1);
    const bad = await fetch(`${base}/v1/notices/events`, { method: 'POST', body: 'nope' });
    assert.equal(bad.status, 400);
  });

  test('anything else is 404', async () => {
    assert.equal((await fetch(`${base}/admin/notices`)).status, 404);
  });
});
