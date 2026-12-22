import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateKey } from '../notices/keygen.mjs';
import { buildEnvelope, fillImages, imageExtFor } from '../notices/sign.mjs';
import { openEnvelope } from '../../src/lib/notices/noticeEnvelope.mjs';
import { verifyEd25519 } from '../../src/lib/notices/ed25519Node.mjs';
import { NOTICE_IMAGE_BASE } from '../../src/lib/notices/noticeKeys.mjs';
import { samplePayload } from '../../src/lib/notices/__tests__/fixtures/samplePayload.mjs';

const KEYGEN = fileURLToPath(new URL('../notices/keygen.mjs', import.meta.url));
const SIGN = fileURLToPath(new URL('../notices/sign.mjs', import.meta.url));

// Every test works inside a fresh temp directory (with a space in its name):
// nothing here may touch the real home directory.
function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'natively notices test '));
}
function newPair() {
  return crypto.generateKeyPairSync('ed25519');
}
// The first bytes of each picture type, then filler: enough for the type sniff.
const PNG = (tail = 'pixels') => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)]);
const JPEG = (tail = 'pixels') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tail)]);
const WEBP = (tail = 'pixels') => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from(tail)]);
function openCtx(entry) {
  return { keys: [entry], revokedKeyIds: [], verify: verifyEd25519, maxSchema: 1 };
}

test('keygen writes a PKCS#8 key file and returns id, rank and x', () => {
  const dir = path.join(tmp(), 'keys');
  const r = generateKey({ rank: 1, dir });
  assert.deepEqual(Object.keys(r).sort(), ['id', 'rank', 'x']);
  assert.equal(r.rank, 1);
  assert.match(r.id, /^[0-9a-f]{16}$/);
  const raw = Buffer.from(r.x, 'base64url');
  assert.equal(raw.length, 32);
  assert.equal(r.id, crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16));

  const file = path.join(dir, `key-${r.id}.pem`);
  const pem = fs.readFileSync(file, 'utf8');
  assert.match(pem, /^-----BEGIN PRIVATE KEY-----/);
  const pub = crypto.createPublicKey(pem).export({ format: 'jwk' });
  assert.equal(pub.x, r.x);

  // Mode bits mean nothing on Windows; only check them where they exist.
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
});

test('keygen refuses to overwrite an existing key file', () => {
  const dir = path.join(tmp(), 'keys');
  const keyPair = newPair();
  const first = generateKey({ rank: 1, dir, keyPair });
  const file = path.join(dir, `key-${first.id}.pem`);
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => generateKey({ rank: 2, dir, keyPair }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('keygen rejects a missing or invalid rank and writes nothing', () => {
  const dir = path.join(tmp(), 'keys');
  for (const rank of [undefined, 0, -1, 1.5, NaN, '2']) {
    assert.throws(() => generateKey({ rank, dir }), /rank/);
  }
  assert.equal(fs.existsSync(dir), false);
});

test('buildEnvelope round-trips through openEnvelope', () => {
  const { publicKey, privateKey } = newPair();
  const x = publicKey.export({ format: 'jwk' }).x;
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const payload = samplePayload();
  const env = buildEnvelope({ payload, privateKeyPem: pem, keyId: 'abcd1234abcd1234' });

  assert.equal(env.v, 1);
  assert.equal(env.key_id, 'abcd1234abcd1234');
  assert.equal(env.payload, JSON.stringify(payload));
  const r = openEnvelope(env, openCtx({ id: env.key_id, rank: 1, x }));
  assert.equal(r.ok, true);
  assert.equal(r.payload.campaign_id, 'new-year-sale-2027');
});

test('buildEnvelope refuses an invalid payload and names the schema error', () => {
  const { privateKey } = newPair();
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const bad = samplePayload();
  bad.trigger = 'not_a_trigger';
  assert.throws(() => buildEnvelope({ payload: bad, privateKeyPem: pem, keyId: 'abcd1234abcd1234' }), /invalid:?/);
  const bad2 = samplePayload();
  delete bad2.campaign_id;
  assert.throws(() => buildEnvelope({ payload: bad2, privateKeyPem: pem, keyId: 'abcd1234abcd1234' }), /campaign_id/);
});

test('buildEnvelope refuses a payload whose image url is outside the notice bucket', () => {
  const { privateKey } = newPair();
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const p = samplePayload();
  p.images[0].url = `https://example.com/${'a'.repeat(64)}.png`;
  assert.throws(() => buildEnvelope({ payload: p, privateKeyPem: pem, keyId: 'abcd1234abcd1234' }), /image_origin/);
});

test('buildEnvelope refuses a missing key id', () => {
  const { privateKey } = newPair();
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  for (const keyId of ['', undefined, 42]) {
    assert.throws(() => buildEnvelope({ payload: samplePayload(), privateKeyPem: pem, keyId }), /key id/);
  }
});

test('fillImages: "auto" takes the sha256 of <dir>/<image id>.* and can fill the url', () => {
  const dir = tmp();
  const bytes = PNG('not really a png');
  fs.writeFileSync(path.join(dir, 'hero.png'), bytes);
  fs.writeFileSync(path.join(dir, 'other.png'), 'x');
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');

  const p = samplePayload();
  p.images[0].sha256 = 'auto';
  const out = fillImages(p, dir);
  assert.equal(out.images[0].sha256, sha);
  assert.equal(out.images[0].url, `${NOTICE_IMAGE_BASE}${'a'.repeat(64)}.png`, 'a given url is kept');
  assert.equal(p.images[0].sha256, 'auto', 'input is not mutated');

  const q = samplePayload();
  q.images[0].sha256 = 'auto';
  q.images[0].url = 'auto';
  const out2 = fillImages(q, dir);
  assert.equal(out2.images[0].url, `${NOTICE_IMAGE_BASE}${sha}.png`);
});

test('fillImages: no file or several files for an image id is an error', () => {
  const dir = tmp();
  const p = samplePayload();
  p.images[0].sha256 = 'auto';
  assert.throws(() => fillImages(p, dir), /hero/);
  fs.writeFileSync(path.join(dir, 'hero.png'), 'a');
  fs.writeFileSync(path.join(dir, 'hero.jpg'), 'b');
  assert.throws(() => fillImages(p, dir), /hero/);
  const noDir = samplePayload();
  noDir.images[0].sha256 = 'auto';
  assert.throws(() => fillImages(noDir, undefined), /--images/);
});

test('fillImages: url "auto" with an explicit sha256 that does not match the file is an error', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'hero.png'), 'pixels');
  const p = samplePayload();
  p.images[0].url = 'auto';
  assert.throws(() => fillImages(p, dir), /does not match/);
});

test('fillImages leaves explicit sha256 values alone and needs no directory', () => {
  const p = samplePayload();
  const out = fillImages(p, undefined);
  assert.deepEqual(out, p);
});

test('CLI: keygen then sign produce an envelope that opens, and warn about an unlisted key', () => {
  const work = tmp();
  const keyDir = path.join(work, 'my keys');
  const out = execFileSync(process.execPath, [KEYGEN, '--rank', '1', '--dir', keyDir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const entry = JSON.parse(out);
  assert.deepEqual(Object.keys(entry).sort(), ['id', 'rank', 'x']);

  const imgDir = path.join(work, 'images');
  fs.mkdirSync(imgDir);
  fs.writeFileSync(path.join(imgDir, 'hero.png'), PNG());
  const payload = samplePayload();
  payload.images[0].sha256 = 'auto';
  payload.images[0].url = 'auto';
  const payloadFile = path.join(work, 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify(payload));
  const outFile = path.join(work, 'envelope.json');

  const res = spawnSync(
    process.execPath,
    [SIGN, payloadFile, '--key', entry.id, '--key-dir', keyDir, '--images', imgDir, '--out', outFile],
    { encoding: 'utf8' },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /NOTICE_PUBLIC_KEYS/);

  const env = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  const r = openEnvelope(env, openCtx(entry));
  assert.equal(r.ok, true);
  assert.equal(r.keyId, entry.id);
  const sha = crypto.createHash('sha256').update(PNG()).digest('hex');
  assert.equal(r.payload.images[0].sha256, sha);
  assert.equal(r.payload.images[0].url, `${NOTICE_IMAGE_BASE}${sha}.png`);
});

test('CLI: sign fails clearly for an unknown key, a bad payload and a bad key id', () => {
  const work = tmp();
  const payloadFile = path.join(work, 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify(samplePayload()));
  const run = (args) => spawnSync(process.execPath, [SIGN, payloadFile, ...args], { encoding: 'utf8' });

  const missing = run(['--key', '0123456789abcdef', '--key-dir', work]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /key-0123456789abcdef\.pem/);

  const traversal = run(['--key', '../../x', '--key-dir', work]);
  assert.notEqual(traversal.status, 0);
  assert.match(traversal.stderr, /key id/);

  const keyDir = path.join(work, 'k');
  const entry = JSON.parse(execFileSync(process.execPath, [KEYGEN, '--rank', '1', '--dir', keyDir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const bad = samplePayload();
  bad.trigger = 'nope';
  const badFile = path.join(work, 'bad.json');
  fs.writeFileSync(badFile, JSON.stringify(bad));
  const r = spawnSync(process.execPath, [SIGN, badFile, '--key', entry.id, '--key-dir', keyDir], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /trigger/);
});

test('CLI: sign refuses a key file whose content does not match its id', () => {
  const work = tmp();
  const keyDir = path.join(work, 'k');
  const a = generateKey({ rank: 1, dir: keyDir });
  const b = generateKey({ rank: 1, dir: keyDir });
  fs.copyFileSync(path.join(keyDir, `key-${b.id}.pem`), path.join(keyDir, `key-${a.id}.pem`));
  const payloadFile = path.join(work, 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify(samplePayload()));
  const r = spawnSync(process.execPath, [SIGN, payloadFile, '--key', a.id, '--key-dir', keyDir], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not match/);
});

test('buildEnvelope uses the full known key list: a higher rank reports what it retires', () => {
  const low = newPair();
  const high = newPair();
  const lowX = low.publicKey.export({ format: 'jwk' }).x;
  const highX = high.publicKey.export({ format: 'jwk' }).x;
  const knownKeys = [{ id: 'low0low0low0low0', rank: 1, x: lowX }, { id: 'high1high1high1h', rank: 2, x: highX }];
  const pem = high.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const original = console.error;
  const notes = [];
  console.error = (m) => notes.push(String(m));
  try {
    const env = buildEnvelope({ payload: samplePayload(), privateKeyPem: pem, keyId: 'high1high1high1h', knownKeys });
    const r = openEnvelope(env, { keys: knownKeys, revokedKeyIds: [], verify: verifyEd25519, maxSchema: 1 });
    assert.deepEqual(r.revokes, ['low0low0low0low0']);
  } finally {
    console.error = original;
  }
  assert.ok(notes.some((n) => n.includes('low0low0low0low0')));
});

test('sign refuses a key file that is not Ed25519', () => {
  const work = tmp();
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => buildEnvelope({ payload: samplePayload(), privateKeyPem: pem, keyId: 'abcd1234abcd1234' }), /not an Ed25519/);
  const keyDir = path.join(work, 'k');
  fs.mkdirSync(keyDir);
  fs.writeFileSync(path.join(keyDir, 'key-0123456789abcdef.pem'), pem);
  const payloadFile = path.join(work, 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify(samplePayload()));
  const r = spawnSync(process.execPath, [SIGN, payloadFile, '--key', '0123456789abcdef', '--key-dir', keyDir], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not an Ed25519/);
});

// Symlink creation needs extra rights on Windows, so this runs on POSIX only.
test('CLI still runs when the script is reached through a symlink', { skip: process.platform === 'win32' }, () => {
  const work = tmp();
  const link = path.join(work, 'linked');
  fs.symlinkSync(path.dirname(KEYGEN), link);
  const keyDir = path.join(work, 'k');
  const out = execFileSync(process.execPath, [path.join(link, 'keygen.mjs'), '--rank', '1', '--dir', keyDir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const entry = JSON.parse(out);
  assert.ok(fs.existsSync(path.join(keyDir, `key-${entry.id}.pem`)));
});

// ---------- final review M3: stored picture names ----------

test('imageExtFor names the picture by its bytes: png, jpg (for JPEG) or webp, nothing else', () => {
  assert.equal(imageExtFor(PNG()), 'png');
  assert.equal(imageExtFor(JPEG()), 'jpg');
  assert.equal(imageExtFor(WEBP()), 'webp');
  assert.equal(imageExtFor(Buffer.from('GIF89a......')), null);
  assert.equal(imageExtFor(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(imageExtFor(Buffer.alloc(0)), null);
});

test('fillImages: url "auto" takes the extension from the bytes, so it matches the server\'s <sha256>.<ext>', () => {
  for (const [file, bytes, ext] of [['hero.jpeg', JPEG(), 'jpg'], ['hero.JPG', JPEG(), 'jpg'], ['hero.webp', WEBP(), 'webp'], ['hero.jpg', PNG(), 'png']]) {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, file), bytes);
    const p = samplePayload();
    p.images[0].sha256 = 'auto';
    p.images[0].url = 'auto';
    const out = fillImages(p, dir);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(out.images[0].url, `${NOTICE_IMAGE_BASE}${sha}.${ext}`, file);
  }
});

test('fillImages: url "auto" refuses a picture that is not PNG, JPEG or WebP', () => {
  // hero.gif is not even looked at (item 22: only .png/.jpg/.jpeg/.webp names)
  for (const [file, bytes, error] of [['hero.gif', Buffer.from('GIF89a......'), /exactly one file named hero\.png/], ['hero.png', Buffer.from('not a picture'), /not a PNG, JPEG or WebP/]]) {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, file), bytes);
    const p = samplePayload();
    p.images[0].sha256 = 'auto';
    p.images[0].url = 'auto';
    assert.throws(() => fillImages(p, dir), error, file);
  }
});

test('buildEnvelope self-check refuses an image name the server would never store', () => {
  const { privateKey } = newPair();
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const hex = 'a'.repeat(64);
  for (const name of [`${hex}.jpeg`, `${hex}.gif`, 'hero.png', `${'A'.repeat(64)}.png`, `${hex.slice(1)}.png`]) {
    const p = samplePayload();
    p.images[0].url = `${NOTICE_IMAGE_BASE}${name}`;
    assert.throws(() => buildEnvelope({ payload: p, privateKeyPem: pem, keyId: 'abcd1234abcd1234' }), /image_origin|invalid/, name);
  }
});

// ---------- leftover fixes 2026-12-21 ----------

test('item 19: one shared sniffer for sign.mjs and notice.mjs, with the full 8-byte PNG signature', async () => {
  const shared = await import('../notices/imageType.mjs');
  const cli = await import('../notices/notice.mjs');
  assert.equal(cli.sniffImageType, shared.sniffImageType, 'notice.mjs re-exports the shared one');
  assert.equal(imageExtFor, shared.imageExtFor, 'sign.mjs re-exports the shared one');
  assert.equal(shared.sniffImageType(PNG()), 'image/png');
  assert.equal(imageExtFor(PNG()), 'png');
  // "\x89PNG" alone (bytes 5 to 8 wrong) is not a PNG any more
  const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.from('xx')]);
  assert.equal(shared.sniffImageType(fake), null);
  assert.equal(imageExtFor(fake), null);
  assert.equal(shared.sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png', 'a Uint8Array works too');
  assert.equal(shared.sniffImageType(null), null);
  for (const file of ['sign.mjs', 'notice.mjs']) {
    const src = fs.readFileSync(fileURLToPath(new URL(`../notices/${file}`, import.meta.url)), 'utf8');
    assert.match(src, /from '\.\/imageType\.mjs'/, file);
    assert.doesNotMatch(src, /0x89/, `${file} has no sniffer of its own`);
  }
});

test('item 22: fillImages matches <id>.<png|jpg|jpeg|webp> with the extension in any case, and nothing else', () => {
  const dir = tmp();
  const bytes = PNG('upper');
  fs.writeFileSync(path.join(dir, 'hero.PNG'), bytes);
  fs.writeFileSync(path.join(dir, 'hero.psd'), 'layers');
  fs.writeFileSync(path.join(dir, 'hero.png.bak'), 'old');
  fs.writeFileSync(path.join(dir, 'heroic.png'), PNG('other'));
  const p = samplePayload();
  p.images[0].sha256 = 'auto';
  p.images[0].url = 'auto';
  const out = fillImages(p, dir);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(out.images[0].sha256, sha);
  assert.equal(out.images[0].url, `${NOTICE_IMAGE_BASE}${sha}.png`);
  fs.writeFileSync(path.join(dir, 'hero.Jpeg'), JPEG());
  assert.throws(() => fillImages(p, dir), /exactly one file named hero\.png, \.jpg, \.jpeg or \.webp/);
});

test('item 22: keygen makes the key folder owner-only (0700) and warns when an existing one is open', async () => {
  const { ensureKeyDir, checkKeyDir } = await import('../notices/keygen.mjs');
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const parent = tmp();
  // The macOS/Linux branch reads real POSIX mode bits, so it can only be run
  // against a real folder on a POSIX host: on a Windows host fs.statSync
  // reports 0o666/0o777 whatever the ACLs say, and forcing platform 'darwin'
  // there would assert macOS behaviour on bits Windows does not have.
  if (process.platform !== 'win32') {
    const fresh = path.join(parent, 'keys here');
    const r = ensureKeyDir(fresh, { platform: 'darwin', warn });
    assert.equal(r.created, true);
    assert.equal(warnings.length, 0);
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o700, 'created 0700 whatever the umask');
    const open = path.join(parent, 'open');
    fs.mkdirSync(open);
    fs.chmodSync(open, 0o755);
    const k = generateKey({ rank: 1, dir: open, warn });
    assert.match(k.id, /^[0-9a-f]{16}$/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /readable by other users \(mode 755\)/);
    assert.match(warnings[0], /chmod 700/);
    assert.equal(fs.statSync(open).mode & 0o777, 0o755, 'an existing folder is not changed, only reported');
  }
  // on Windows the mode bits mean nothing: the folder is made, never chmod-ed,
  // never a warning there. Exercised on every host through the injected platform.
  warnings.length = 0;
  const winFresh = path.join(parent, 'win keys here');
  const rw = ensureKeyDir(winFresh, { platform: 'win32', warn });
  assert.deepEqual(rw, { created: true, mode: null, warned: false });
  assert.ok(fs.statSync(winFresh).isDirectory());
  assert.equal(warnings.length, 0);
  const w = checkKeyDir(parent, { platform: 'win32', warn });
  assert.deepEqual(w, { mode: null, warned: false });
  assert.equal(warnings.length, 0);
});

test('item 22: sign warns about an open key folder', { skip: process.platform === 'win32' }, () => {
  const keyDir = tmp();
  const { id } = generateKey({ rank: 1, dir: keyDir });
  fs.chmodSync(keyDir, 0o750);
  const payloadFile = path.join(tmp(), 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify(samplePayload()));
  const r = spawnSync(process.execPath, [SIGN, payloadFile, '--key', id, '--key-dir', keyDir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /readable by other users \(mode 750\)/);
});

test('2026-12-21: --image-base points url "auto" at a local folder; a non-local http base is refused', () => {
  const dir = tmp();
  const bytes = PNG('demo');
  fs.writeFileSync(path.join(dir, 'hero.png'), bytes);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const local = 'http://127.0.0.1:4555/notice-images/';
  const p = samplePayload();
  p.images[0].sha256 = 'auto';
  p.images[0].url = 'auto';
  const filled = fillImages(p, dir, local);
  assert.equal(filled.images[0].url, `${local}${sha}.png`);

  const { publicKey, privateKey } = newPair();
  const x = publicKey.export({ format: 'jwk' }).x;
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const env = buildEnvelope({ payload: filled, privateKeyPem: pem, keyId: 'abcd1234abcd1234', imageBase: local });
  // the app's own check: only a run that trusts that folder opens it
  assert.equal(openEnvelope(env, { ...openCtx({ id: env.key_id, rank: 1, x }), imageBase: local }).ok, true);
  assert.equal(openEnvelope(env, openCtx({ id: env.key_id, rank: 1, x })).error, 'image_origin', 'the default (packaged) base refuses it');
  // without the base the self-check refuses the local url
  assert.throws(() => buildEnvelope({ payload: filled, privateKeyPem: pem, keyId: 'abcd1234abcd1234' }), /image_origin/);

  for (const bad of ['http://example.com/notice-images/', 'http://192.168.1.5:80/x/', 'ftp://127.0.0.1/x/', 'http://127.0.0.1:4555/no-slash', 'not a url']) {
    assert.throws(() => fillImages(p, dir, bad), /--image-base/, bad);
    assert.throws(() => buildEnvelope({ payload: samplePayload(), privateKeyPem: pem, keyId: 'abcd1234abcd1234', imageBase: bad }), /--image-base/, bad);
  }
  assert.doesNotThrow(() => fillImages(p, dir, 'http://localhost:9/i/'));
  assert.doesNotThrow(() => fillImages(p, dir, 'https://cdn.example.com/i/'));
});

test('2026-12-21: CLI sign --image-base refuses a non-local http base and writes nothing', () => {
  const work = tmp();
  const keyDir = path.join(work, 'keys');
  const entry = JSON.parse(execFileSync(process.execPath, [KEYGEN, '--rank', '1', '--dir', keyDir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const payloadFile = path.join(work, 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify(samplePayload()));
  const outFile = path.join(work, 'envelope.json');
  const res = spawnSync(process.execPath, [SIGN, payloadFile, '--key', entry.id, '--key-dir', keyDir, '--image-base', 'http://example.com/i/', '--out', outFile], { encoding: 'utf8' });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--image-base must be an https address, or http on 127\.0\.0\.1 or localhost/);
  assert.equal(fs.existsSync(outFile), false);
});
