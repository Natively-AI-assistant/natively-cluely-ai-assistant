// Signs a server notice.
//
//   node scripts/notices/sign.mjs <payload.json> --key <id> [--key-dir <folder>]
//        [--images <folder>] [--out <envelope.json>]
//
// Reads the payload, fills images[].sha256 (and url) when they say "auto",
// validates it with the same schema the app uses, signs it, opens the result
// again exactly as the app would (self-check) and writes the envelope.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { validatePayload, RENDERER_SCHEMA_VERSION } from '../../src/lib/notices/noticeSchema.mjs';
import { openEnvelope } from '../../src/lib/notices/noticeEnvelope.mjs';
import { signEd25519, verifyEd25519 } from '../../src/lib/notices/ed25519Node.mjs';
import { NOTICE_PUBLIC_KEYS, NOTICE_IMAGE_BASE } from '../../src/lib/notices/noticeKeys.mjs';
import { defaultKeyDir, keyIdFromX } from './keygen.mjs';

const KEY_ID_RE = /^[0-9a-f]{16}$/;

/**
 * The stored file extension for the picture the bytes really are: png, jpg or
 * webp, the same names natively-api gives an upload (`<sha256>.<ext>`, jpeg
 * stored as jpg). null for anything else.
 */
export function imageExtFor(bytes) {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function assertKeyId(keyId) {
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId)) {
    throw new Error('key id must be 16 lowercase hex characters (the id keygen printed)');
  }
}

/**
 * Returns a copy of the payload with images[].sha256 (and url) filled in where
 * they say "auto". The file for image `hero` is the one file named `hero.*` in `imagesDir`.
 */
export function fillImages(payload, imagesDir) {
  const out = structuredClone(payload);
  if (!Array.isArray(out.images)) return out;
  for (const img of out.images) {
    if (img === null || typeof img !== 'object') continue;
    if (img.sha256 !== 'auto' && img.url !== 'auto') continue;
    if (!imagesDir) throw new Error(`image "${img.id}" uses "auto": pass --images <folder>`);
    const id = String(img.id);
    const files = fs.readdirSync(imagesDir).filter((n) => n.startsWith(`${id}.`) && fs.statSync(path.join(imagesDir, n)).isFile());
    if (files.length !== 1) {
      throw new Error(`image "${id}": expected exactly one file named ${id}.* in ${imagesDir}, found ${files.length}`);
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
      img.url = `${NOTICE_IMAGE_BASE}${sha}.${ext}`;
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
export function buildEnvelope({ payload, privateKeyPem, keyId, knownKeys = NOTICE_PUBLIC_KEYS }) {
  if (typeof keyId !== 'string' || keyId.length === 0) throw new Error('key id is required');
  const checked = validatePayload(payload, { maxSchema: RENDERER_SCHEMA_VERSION });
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
      out: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length !== 1 || !values.key) {
    throw new Error('usage: sign.mjs <payload.json> --key <id> [--key-dir <folder>] [--images <folder>] [--out <envelope.json>]');
  }
  const keyId = values.key;
  assertKeyId(keyId);

  const keyFile = path.join(values['key-dir'] ?? defaultKeyDir(), `key-${keyId}.pem`);
  if (!fs.existsSync(keyFile)) throw new Error(`key file not found: ${keyFile}`);
  const privateKeyPem = fs.readFileSync(keyFile, 'utf8');
  const actualId = keyIdFromX(publicX(privateKeyPem));
  if (actualId !== keyId) {
    throw new Error(`key file ${keyFile} does not match its name: the key inside has id ${actualId}`);
  }

  const payload = fillImages(JSON.parse(fs.readFileSync(positionals[0], 'utf8')), values.images);
  const envelope = buildEnvelope({ payload, privateKeyPem, keyId });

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
