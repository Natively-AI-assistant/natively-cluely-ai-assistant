import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openEnvelope } from '../noticeEnvelope.mjs';
import { NOTICE_PUBLIC_KEYS, NOTICE_IMAGE_BASE } from '../noticeKeys.mjs';
import { verifyEd25519, signEd25519 } from '../ed25519Node.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';
import { moduleSpecifiers } from './fixtures/moduleSpecifiers.mjs';

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);

function makeKey(id, rank) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    entry: { id, rank, x: publicKey.export({ format: 'jwk' }).x },
    pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
function sign(key, payloadText) {
  return { v: 1, key_id: key.entry.id, payload: payloadText, sig: signEd25519(key.pem, payloadText) };
}
const ctxFor = (keys, extra = {}) => ({
  keys: keys.map((k) => k.entry),
  revokedKeyIds: [],
  verify: verifyEd25519,
  maxSchema: 1,
  ...extra,
});

test('a correctly signed envelope opens', () => {
  const k1 = makeKey('k1', 1);
  const r = openEnvelope(sign(k1, JSON.stringify(samplePayload())), ctxFor([k1]));
  assert.equal(r.ok, true);
  assert.equal(r.payload.campaign_id, 'new-year-sale-2027');
  assert.equal(r.keyId, 'k1');
  assert.deepEqual(r.revokes, []);
});

test('one changed byte in payload fails as bad_signature', () => {
  const k1 = makeKey('k1', 1);
  const env = sign(k1, JSON.stringify(samplePayload()));
  env.payload = env.payload.replace('new-year-sale-2027', 'new-year-sale-2028');
  assert.deepEqual(openEnvelope(env, ctxFor([k1])), { ok: false, error: 'bad_signature' });
});

test('a signature from a different key fails as bad_signature', () => {
  const k1 = makeKey('k1', 1);
  const other = makeKey('k1', 1);
  const env = sign(other, JSON.stringify(samplePayload()));
  assert.equal(openEnvelope(env, ctxFor([k1])).error, 'bad_signature');
});

test('a key not in the list is unknown_key', () => {
  const k1 = makeKey('k1', 1);
  const stranger = makeKey('zz', 1);
  const r = openEnvelope(sign(stranger, JSON.stringify(samplePayload())), ctxFor([k1]));
  assert.deepEqual(r, { ok: false, error: 'unknown_key' });
});

test('a revoked key id is revoked_key', () => {
  const k1 = makeKey('k1', 1);
  const r = openEnvelope(sign(k1, JSON.stringify(samplePayload())), ctxFor([k1], { revokedKeyIds: ['k1'] }));
  assert.deepEqual(r, { ok: false, error: 'revoked_key' });
});

test('a revoked key is refused even when its signature is valid and verify is never reached', () => {
  const k1 = makeKey('k1', 1);
  let called = false;
  const verify = () => { called = true; return true; };
  const r = openEnvelope(sign(k1, '{}'), ctxFor([k1], { revokedKeyIds: ['k1'], verify }));
  assert.equal(r.error, 'revoked_key');
  assert.equal(called, false);
});

test('signing with rank 2 revokes rank 1', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const r = openEnvelope(sign(k2, JSON.stringify(samplePayload())), ctxFor([k1, k2]));
  assert.equal(r.ok, true);
  assert.deepEqual(r.revokes, ['k1']);
  assert.equal(r.keyId, 'k2');
});

test('signing with rank 1 revokes nothing, rank 2 stays', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const r = openEnvelope(sign(k1, JSON.stringify(samplePayload())), ctxFor([k1, k2]));
  assert.deepEqual(r.revokes, []);
});

test('an image outside NOTICE_IMAGE_BASE is image_origin', () => {
  const k1 = makeKey('k1', 1);
  const p = samplePayload();
  p.images[0].url = `https://evil.example.com/${'a'.repeat(64)}.png`;
  const r = openEnvelope(sign(k1, JSON.stringify(p)), ctxFor([k1]));
  assert.deepEqual(r, { ok: false, error: 'image_origin', revokes: [] });
});

test('rank-2 valid signature with schema_too_new still revokes rank 1', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const p = samplePayload();
  p.schema_version = 2;
  const r = openEnvelope(sign(k2, JSON.stringify(p)), ctxFor([k1, k2]));
  assert.deepEqual(r, { ok: false, error: 'schema_too_new', revokes: ['k1'] });
});

test('rank-2 valid signature with bad_json, unknown block and image_origin still revokes rank 1', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const ctx = ctxFor([k1, k2]);
  assert.deepEqual(openEnvelope(sign(k2, 'not json'), ctx), { ok: false, error: 'bad_json', revokes: ['k1'] });
  const blk = samplePayload(); blk.message.blocks.push({ type: 'video', src: 'x' });
  assert.deepEqual(openEnvelope(sign(k2, JSON.stringify(blk)), ctx), { ok: false, error: 'unknown_block:video', revokes: ['k1'] });
  const img = samplePayload(); img.images[0].url = `https://evil.example.com/${'a'.repeat(64)}.png`;
  assert.deepEqual(openEnvelope(sign(k2, JSON.stringify(img)), ctx), { ok: false, error: 'image_origin', revokes: ['k1'] });
});

test('a claimed rank-2 key_id with a bad signature revokes nothing', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const attacker = makeKey('k2', 2);
  const r = openEnvelope(sign(attacker, JSON.stringify(samplePayload())), ctxFor([k1, k2]));
  assert.deepEqual(r, { ok: false, error: 'bad_signature' });
  assert.equal('revokes' in r, false);
});

test('failures before verification carry no revokes', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const env = sign(k2, JSON.stringify(samplePayload()));
  for (const r of [
    openEnvelope({ ...env, v: 2 }, ctxFor([k1, k2])),
    openEnvelope(env, ctxFor([k1])),
    openEnvelope(env, ctxFor([k1, k2], { revokedKeyIds: ['k2'] })),
  ]) assert.equal('revokes' in r, false);
});

test('look-alike folder, dot segments and escaped dot segments are refused as image origins', () => {
  const k1 = makeKey('k1', 1);
  const hex = 'a'.repeat(64);
  const base = NOTICE_IMAGE_BASE;
  const urls = [
    base.replace('notice-images/', 'notice-images-x/') + `${hex}.png`,
    `${base}../private/${hex}.png`,
    `${base}%2e%2e/private/${hex}.png`,
    `${base}%2E%2E/${hex}.png`,
    `${base}sub/${hex}.png`,
    `${base}${hex}.png?x=1`,
  ];
  for (const url of urls) {
    const p = samplePayload(); p.images[0].url = url;
    const r = openEnvelope(sign(k1, JSON.stringify(p)), ctxFor([k1]));
    assert.equal(r.ok, false, url);
    assert.match(r.error, /^(image_origin|invalid:.*)$/, url);
  }
});

test('an unexpected exception reports internal, not shape', () => {
  const k1 = makeKey('k1', 1);
  const keys = [k1.entry];
  Object.defineProperty(keys, 'filter', { get() { throw new Error('boom'); } });
  const r = openEnvelope(sign(k1, JSON.stringify(samplePayload())), { keys, revokedKeyIds: [], verify: verifyEd25519, maxSchema: 1 });
  assert.deepEqual(r, { ok: false, error: 'internal' });
});

test('a payload that fails schema reports the schema error', () => {
  const k1 = makeKey('k1', 1);
  const p = samplePayload();
  p.message.blocks.push({ type: 'video', src: 'x' });
  const r = openEnvelope(sign(k1, JSON.stringify(p)), ctxFor([k1]));
  assert.deepEqual(r, { ok: false, error: 'unknown_block:video', revokes: [] });
});

test('a schema newer than maxSchema is reported', () => {
  const k1 = makeKey('k1', 1);
  const p = samplePayload();
  p.schema_version = 2;
  assert.equal(openEnvelope(sign(k1, JSON.stringify(p)), ctxFor([k1])).error, 'schema_too_new');
});

test('signed text that is not JSON is bad_json', () => {
  const k1 = makeKey('k1', 1);
  assert.deepEqual(openEnvelope(sign(k1, 'not json {'), ctxFor([k1])), { ok: false, error: 'bad_json', revokes: [] });
});

test('malformed envelopes return shape and never throw', () => {
  const k1 = makeKey('k1', 1);
  const good = sign(k1, JSON.stringify(samplePayload()));
  const cases = [
    undefined, null, 5, 'x', [], [good],
    { ...good, v: 2 }, { ...good, v: '1' }, { ...good, v: undefined },
    { ...good, key_id: undefined }, { ...good, key_id: 7 }, { ...good, key_id: '' },
    { ...good, payload: undefined }, { ...good, payload: { a: 1 } }, { ...good, payload: 12 },
    { ...good, sig: undefined }, { ...good, sig: 5 }, { ...good, sig: '' },
  ];
  for (const c of cases) {
    const r = openEnvelope(c, ctxFor([k1]));
    assert.deepEqual(r, { ok: false, error: 'shape' }, JSON.stringify(c));
  }
});

test('a signature that is not base64url is bad_signature', () => {
  const k1 = makeKey('k1', 1);
  const good = sign(k1, JSON.stringify(samplePayload()));
  for (const sig of ['***not base64***', good.sig + '=', good.sig + '+/', 'AAAA AAAA', good.sig.slice(0, 10)]) {
    const r = openEnvelope({ ...good, sig }, ctxFor([k1]));
    assert.deepEqual(r, { ok: false, error: 'bad_signature' }, sig);
  }
});

test('a verify function that throws gives bad_signature, not an exception', () => {
  const k1 = makeKey('k1', 1);
  const verify = () => { throw new Error('boom'); };
  const r = openEnvelope(sign(k1, JSON.stringify(samplePayload())), ctxFor([k1], { verify }));
  assert.deepEqual(r, { ok: false, error: 'bad_signature' });
});

test('a verify function returning a truthy non-true value does not pass', () => {
  const k1 = makeKey('k1', 1);
  const verify = () => 'yes';
  const r = openEnvelope(sign(k1, JSON.stringify(samplePayload())), ctxFor([k1], { verify }));
  assert.equal(r.error, 'bad_signature');
});

test('missing or broken ctx never throws and fails closed', () => {
  const k1 = makeKey('k1', 1);
  const env = sign(k1, JSON.stringify(samplePayload()));
  assert.equal(openEnvelope(env, undefined).ok, false);
  assert.equal(openEnvelope(env, {}).ok, false);
  assert.equal(openEnvelope(env, ctxFor([k1], { keys: [] })).error, 'unknown_key');
  assert.equal(openEnvelope(env, ctxFor([k1], { verify: undefined })).ok, false);
});

test('inherited and prototype keys are not trusted as envelope fields', () => {
  const k1 = makeKey('k1', 1);
  const good = sign(k1, JSON.stringify(samplePayload()));
  const inherited = Object.create(good);
  assert.deepEqual(openEnvelope(inherited, ctxFor([k1])), { ok: false, error: 'shape' });
});

test('NOTICE_PUBLIC_KEYS is a frozen list of well formed entries', () => {
  assert.ok(Object.isFrozen(NOTICE_PUBLIC_KEYS));
  const ids = new Set();
  for (const k of NOTICE_PUBLIC_KEYS) {
    assert.match(k.id, /^[A-Za-z0-9_-]+$/);
    assert.ok(Number.isInteger(k.rank) && k.rank >= 1);
    assert.match(k.x, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(!ids.has(k.id));
    ids.add(k.id);
    // keygen's id: the first 16 hex of sha256 over the raw 32-byte public key
    const raw = Buffer.from(k.x, 'base64url');
    assert.equal(raw.length, 32);
    assert.equal(k.id, crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16));
  }
});

test('NOTICE_IMAGE_BASE is an https origin path ending in a slash', () => {
  assert.match(NOTICE_IMAGE_BASE, /^https:\/\/[^/]+\/storage\/v1\/object\/public\/notice-images\/$/);
  assert.equal(new URL(NOTICE_IMAGE_BASE).href, NOTICE_IMAGE_BASE);
});

test('the shipped fixture envelope opens with the fixture test key', () => {
  const env = JSON.parse(readFileSync(fixture('envelope-v1.json'), 'utf8'));
  const key = JSON.parse(readFileSync(fixture('test-key.json'), 'utf8'));
  assert.equal(key.id, 'test1');
  assert.equal(key.rank, 1);
  const r = openEnvelope(env, { keys: [key], revokedKeyIds: [], verify: verifyEd25519, maxSchema: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.keyId, 'test1');
  assert.equal(r.payload.campaign_id, 'new-year-sale-2027');
});

test('the shipped fixture envelope does not open with the shipped production keys', () => {
  const env = JSON.parse(readFileSync(fixture('envelope-v1.json'), 'utf8'));
  const r = openEnvelope(env, { keys: [...NOTICE_PUBLIC_KEYS], revokedKeyIds: [], verify: verifyEd25519, maxSchema: 1 });
  assert.equal(r.ok, false);
});

test('envelope module has no node:crypto or ed25519Node import', () => {
  const src = readFileSync(new URL('../noticeEnvelope.mjs', import.meta.url), 'utf8');
  const specs = moduleSpecifiers(src);
  assert.ok(specs.includes('./noticeSchema.mjs'), `sees the real imports: ${specs.join(', ')}`);
  for (const s of specs) assert.doesNotMatch(s, /crypto|ed25519Node|<computed>/, s);
});

test('item 23: the import scan is not line-based', () => {
  const multi = "import {\n  createHash,\n} from 'node:crypto';\n";
  assert.deepEqual(moduleSpecifiers(multi), ['node:crypto']);
  assert.deepEqual(moduleSpecifiers("const c = await import(\n 'node:crypto');"), ['node:crypto']);
  assert.deepEqual(moduleSpecifiers("const c = require( 'crypto' )"), ['crypto']);
  assert.deepEqual(moduleSpecifiers("export { verifyEd25519 } from './ed25519Node.mjs'"), ['./ed25519Node.mjs']);
  assert.deepEqual(moduleSpecifiers("import 'node:crypto'"), ['node:crypto']);
  assert.ok(moduleSpecifiers("const m = 'node:' + 'crypto'; await import(m)").includes('<computed>'));
  assert.deepEqual(moduleSpecifiers("// import x from 'node:crypto'\n/* require('crypto') */"), []);
});

test('item 21: a validator that throws after a verified signature still returns the revokes', () => {
  const k1 = makeKey('k1', 1);
  const k2 = makeKey('k2', 2);
  const ctx = ctxFor([k1, k2]);
  Object.defineProperty(ctx, 'maxSchema', { get() { throw new Error('boom'); } });
  const r = openEnvelope(sign(k2, JSON.stringify(samplePayload())), ctx);
  assert.deepEqual(r, { ok: false, error: 'validate_internal', revokes: ['k1'] });
});

test('image names must be <sha256 hex>.<png|jpg|webp>, the name natively-api stores', () => {
  const k1 = makeKey('k1', 1);
  const hex = 'b'.repeat(64);
  for (const ext of ['png', 'jpg', 'webp']) {
    const p = samplePayload(); p.images[0].url = `${NOTICE_IMAGE_BASE}${hex}.${ext}`;
    assert.equal(openEnvelope(sign(k1, JSON.stringify(p)), ctxFor([k1])).ok, true, ext);
  }
  for (const name of [`${hex}.jpeg`, `${hex}.gif`, `${hex}.PNG`, `${'B'.repeat(64)}.png`, `${hex}0.png`, 'hero.png', `${hex}`, `${hex}.png.png`]) {
    const p = samplePayload(); p.images[0].url = `${NOTICE_IMAGE_BASE}${name}`;
    const r = openEnvelope(sign(k1, JSON.stringify(p)), ctxFor([k1]));
    assert.equal(r.ok, false, name);
    assert.match(r.error, /^(image_origin|invalid:.*)$/, name);
  }
});
