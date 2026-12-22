// Signs a server notice.
//
//   node scripts/notices/sign.mjs <payload.json> --key <id> [--key-dir <folder>]
//        [--images <folder>] [--image-base <url>] [--out <envelope.json>]
//
// Reads the payload, fills images[].sha256 (and url) when they say "auto",
// validates it with the same schema the app uses, signs it, opens the result
// again exactly as the app would (self-check) and writes the envelope.
//
// --image-base is for a local demo only: url "auto" then points at that folder
// (https, or http on 127.0.0.1/localhost, e.g. mockServer.mjs --images), and
// the self-check trusts it. Only a development run with the same
// NATIVELY_NOTICES_IMAGE_BASE shows such a picture; packaged apps refuse it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { validatePayload, RENDERER_SCHEMA_VERSION } from '../../src/lib/notices/noticeSchema.mjs';
import { openEnvelope } from '../../src/lib/notices/noticeEnvelope.mjs';
import { signEd25519, verifyEd25519 } from '../../src/lib/notices/ed25519Node.mjs';
import { NOTICE_PUBLIC_KEYS, NOTICE_IMAGE_BASE } from '../../src/lib/notices/noticeKeys.mjs';
import { isAllowedImageBase } from '../../src/lib/notices/noticeImageBase.mjs';
import { defaultKeyDir, keyIdFromX, checkKeyDir } from './keygen.mjs';
import { imageExtFor } from './imageType.mjs';

// The one shared sniffer (imageType.mjs), re-exported for existing callers.
export { imageExtFor };

const KEY_ID_RE = /^[0-9a-f]{16}$/;

function assertKeyId(keyId) {
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId)) {
    throw new Error('key id must be 16 lowercase hex characters (the id keygen printed)');
  }
}

/** https anywhere, or plain http on this machine only, ending in "/" (noticeImageBase.mjs). */
export function assertImageBase(base) {
  if (!isAllowedImageBase(base)) {
    throw new Error('--image-base must be an https address, or http on 127.0.0.1 or localhost, ending with "/"');
  }
}

/** `<image id>.<png|jpg|jpeg|webp>`, the extension in any case (hero.PNG). */
const pictureFileFor = (id) => new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(png|jpe?g|webp)$`, 'i');

/**
 * Returns a copy of the payload with images[].sha256 (and url) filled in where
 * they say "auto". The file for image `hero` is the one picture file named
 * `hero.png|jpg|jpeg|webp` (extension in any case) in `imagesDir`; other
 * files (hero.psd, hero.png.bak) are not looked at.
 */
export function fillImages(payload, imagesDir, imageBase = NOTICE_IMAGE_BASE) {
  assertImageBase(imageBase);
  const out = structuredClone(payload);
  if (!Array.isArray(out.images)) return out;
  for (const img of out.images) {
    if (img === null || typeof img !== 'object') continue;
    if (img.sha256 !== 'auto' && img.url !== 'auto') continue;
    if (!imagesDir) throw new Error(`image "${img.id}" uses "auto": pass --images <folder>`);
    const id = String(img.id);
    const name = pictureFileFor(id);
    const files = fs.readdirSync(imagesDir).filter((n) => name.test(n) && fs.statSync(path.join(imagesDir, n)).isFile());
    if (files.length !== 1) {
      throw new Error(`image "${id}": expected exactly one file named ${id}.png, .jpg, .jpeg or .webp in ${imagesDir}, found ${files.length}`);
    }
    const file = files[0];
    const bytes = fs.readFileSync(path.join(imagesDir, file));
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (img.sha256 === 'auto') img.sha256 = sha;
    else if (String(img.sha256).toLowerCase() !== sha) {
      throw new Error(`image "${id}": sha256 in the payload does not match ${file}`);
    }
    if (img.url === 'auto') {
      // From the bytes, not the file name: the server stores the upload under
      // the sniffed type, so hero.jpeg (or a PNG saved as .jpg) still matches.
      const ext = imageExtFor(bytes);
      if (!ext) throw new Error(`image "${id}": ${file} is not a PNG, JPEG or WebP picture`);
      img.url = `${imageBase}${sha}.${ext}`;
    }
  }
  return out;
}

function publicX(privateKeyPem) {
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`the key file is not an Ed25519 private key (found ${key.asymmetricKeyType ?? 'unknown'})`);
  }
  return crypto.createPublicKey(key).export({ format: 'jwk' }).x;
}

/**
 * `knownKeys` is the key list the app trusts (default: NOTICE_PUBLIC_KEYS). The self-check
 * uses all of it, plus the signing key itself if it is missing, so `revokes` is meaningful.
 * @returns {{ v: 1, key_id: string, payload: string, sig: string }}
 * @throws when the payload fails the schema or the finished envelope does not open
 */
export function buildEnvelope({ payload, privateKeyPem, keyId, knownKeys = NOTICE_PUBLIC_KEYS, imageBase = NOTICE_IMAGE_BASE }) {
  assertImageBase(imageBase);
  if (typeof keyId !== 'string' || keyId.length === 0) throw new Error('key id is required');
  // strictStyle: a palette that does not suit its theme fails here, at signing,
  // rather than being swapped for the default palette on every device.
  const checked = validatePayload(payload, { maxSchema: RENDERER_SCHEMA_VERSION, strictStyle: true });
  if (!checked.ok) throw new Error(`invalid payload: ${checked.error}`);

  // The app verifies these exact UTF-8 bytes, so sign the string we ship.
  const payloadText = JSON.stringify(payload);
  const sig = signEd25519(privateKeyPem, payloadText);
  const envelope = { v: 1, key_id: keyId, payload: payloadText, sig };

  // Self-check: open it the way the app does. The signing key is always in the
  // list (rank 1 when the app does not know it yet), so this also works before
  // NOTICE_PUBLIC_KEYS has any entries.
  const x = publicX(privateKeyPem);
  const known = knownKeys.find((k) => k.id === keyId);
  const keys = [...knownKeys.filter((k) => k.id !== keyId), { id: keyId, rank: known?.rank ?? 1, x }];
  const opened = openEnvelope(envelope, {
    keys,
    revokedKeyIds: [],
    verify: verifyEd25519,
    maxSchema: RENDERER_SCHEMA_VERSION,
    imageBase,
  });
  if (!opened.ok) throw new Error(`self-check failed: ${opened.error}`);
  if (opened.revokes.length > 0) {
    console.error(`Note: this envelope retires key(s) ${opened.revokes.join(', ')} in every app that receives it.`);
  }
  return envelope;
}

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      key: { type: 'string' },
      'key-dir': { type: 'string' },
      images: { type: 'string' },
      'image-base': { type: 'string' },
      out: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length !== 1 || !values.key) {
    throw new Error('usage: sign.mjs <payload.json> --key <id> [--key-dir <folder>] [--images <folder>] [--image-base <url>] [--out <envelope.json>]');
  }
  const keyId = values.key;
  assertKeyId(keyId);

  const keyDir = values['key-dir'] ?? defaultKeyDir();
  const keyFile = path.join(keyDir, `key-${keyId}.pem`);
  if (!fs.existsSync(keyFile)) throw new Error(`key file not found: ${keyFile}`);
  checkKeyDir(keyDir);
  const privateKeyPem = fs.readFileSync(keyFile, 'utf8');
  const actualId = keyIdFromX(publicX(privateKeyPem));
  if (actualId !== keyId) {
    throw new Error(`key file ${keyFile} does not match its name: the key inside has id ${actualId}`);
  }

  const imageBase = values['image-base'] ?? NOTICE_IMAGE_BASE;
  assertImageBase(imageBase);
  const payload = fillImages(JSON.parse(fs.readFileSync(positionals[0], 'utf8')), values.images, imageBase);
  const envelope = buildEnvelope({ payload, privateKeyPem, keyId, imageBase });
  if (imageBase !== NOTICE_IMAGE_BASE) {
    console.error(`Note: pictures point at ${imageBase}. Only a development run with NATIVELY_NOTICES_IMAGE_BASE set to it shows them; packaged apps refuse this envelope.`);
  }

  if (!NOTICE_PUBLIC_KEYS.some((k) => k.id === keyId)) {
    console.error(`Warning: key ${keyId} is not in NOTICE_PUBLIC_KEYS (src/lib/notices/noticeKeys.mjs). Apps will reject this envelope until the key is added and released.`);
  }
  const text = `${JSON.stringify(envelope, null, 2)}\n`;
  if (values.out) {
    fs.writeFileSync(values.out, text);
    console.error(`Envelope written to ${values.out}`);
  } else {
    process.stdout.write(text);
  }
}

// import.meta.url is already resolved through symlinks and junctions, argv[1] is not.
function isMain() {
  if (process.argv[1] === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isMain()) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`sign failed: ${e.message}`);
    process.exitCode = 1;
  }
}
