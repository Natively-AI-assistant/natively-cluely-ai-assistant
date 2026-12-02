// A screenshot the app cannot attach must not vanish without a word
// (2026-12-02). Both Natively upload paths used to skip it (raw fallback over
// 500 KB) and send the question alone, which the model then answered as if
// there never was a screenshot. Now they send images_failed: N, and the API
// tells the model the screenshot did not come through. REAL
// generateWithNatively / streamWithNatively against a captured fetch.
// Platform-neutral: no process.platform branch is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, '../../..');
const { LLMHelper } = require(path.join(root, 'dist-electron/electron/LLMHelper.js'));
const sharp = require(path.join(root, 'node_modules/sharp'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-not-attached-'));
const write = (name, buf) => { const p = path.join(dir, name); fs.writeFileSync(p, buf); return p; };
// Not an image: sharp cannot encode it, and outside Electron there is no nativeImage.
const bigBroken = write('big-broken.png', Buffer.alloc(600 * 1024, 7));
const smallBroken = write('small-broken.jpg', Buffer.alloc(10 * 1024, 7));
const missing = path.join(dir, 'gone.png');
const good = path.join(dir, 'good.png');
await sharp({ create: { width: 2940, height: 1912, channels: 3, background: { r: 240, g: 240, b: 250 } } }).png().toFile(good);

function nativelyHelper() {
  const h = Object.create(LLMHelper.prototype);
  Object.assign(h, {
    nativelyKey: 'nat_test_key', isLocalOnlyMode: false, groqFastTextMode: false, aiResponseLanguage: null,
    currentModelId: 'natively', getDisabledProviderFamilies: () => [], assertOutboundScopes: () => {}, rateLimiters: {},
  });
  return h;
}

async function capture(run, sse = false) {
  const realFetch = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    if (sse) {
      return new Response('data: {"delta":"ok","model":"m"}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify({ content: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try { await run(); } finally { globalThis.fetch = realFetch; }
  return sent;
}
const viaGenerate = (paths) => capture(() => nativelyHelper().generateWithNatively('What is on my screen?', undefined, paths));
const viaStream = (paths) => capture(async () => { for await (const _ of nativelyHelper().streamWithNatively('What is on my screen?', undefined, paths)) { /* drain */ } }, true);

for (const [name, send] of [['generateWithNatively', viaGenerate], ['streamWithNatively', viaStream]]) {
  test(`${name}: a screenshot that cannot be prepared or sent raw is reported, not silently skipped`, async () => {
    const body = await send([bigBroken]);
    assert.ok(body, 'the question is still sent: the user still gets an answer');
    assert.equal(body.images, undefined);
    assert.equal(body.images_failed, 1);
  });

  test(`${name}: a screenshot file that is gone is reported`, async () => {
    const body = await send([missing]);
    assert.equal(body.images_failed, 1);
  });

  test(`${name}: a small file sent raw keeps its real type and is not reported`, async () => {
    const body = await send([smallBroken]);
    assert.equal(body.images.length, 1);
    assert.equal(body.images[0].mime_type, 'image/jpeg', 'a .jpg is not labelled image/png');
    assert.equal(body.images_failed, undefined);
  });

  test(`${name}: a good screenshot goes as JPEG; one lost beside it is still counted`, async () => {
    const body = await send([good, bigBroken]);
    assert.equal(body.images.length, 1);
    assert.equal(body.images[0].mime_type, 'image/jpeg');
    assert.equal(body.images_failed, 1);
  });

  test(`${name}: a text request carries neither field`, async () => {
    const body = await send(undefined);
    assert.equal(body.images, undefined);
    assert.equal(body.images_failed, undefined);
  });
}
