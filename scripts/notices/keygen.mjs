// Makes an Ed25519 signing key for server notices.
//
//   node scripts/notices/keygen.mjs --rank 1 [--dir <folder>]
//
// The private key is written to <folder>/key-<id>.pem (default folder:
// ~/.natively-notices). The public half is printed as one JSON line to paste
// into NOTICE_PUBLIC_KEYS (src/lib/notices/noticeKeys.mjs) and into the API's
// NOTICE_PUBLIC_KEYS environment variable. See README.md in this folder.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export function defaultKeyDir() {
  return path.join(os.homedir(), '.natively-notices');
}

/** id = first 16 hex characters of sha256 over the raw 32-byte public key. */
export function keyIdFromX(x) {
  return crypto.createHash('sha256').update(Buffer.from(x, 'base64url')).digest('hex').slice(0, 16);
}

/**
 * @param {{ rank: number, dir?: string, keyPair?: { publicKey: crypto.KeyObject, privateKey: crypto.KeyObject } }} opts
 *   keyPair exists so tests can force a collision; normal callers leave it out.
 * @returns {{ id: string, rank: number, x: string }}
 */
export function generateKey({ rank, dir = defaultKeyDir(), keyPair } = {}) {
  if (!Number.isInteger(rank) || rank < 1) {
    throw new Error('rank must be a whole number of 1 or more (1 = current key, 2 = next key)');
  }
  const { publicKey, privateKey } = keyPair ?? crypto.generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x;
  const id = keyIdFromX(x);
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // 'wx' fails with EEXIST instead of replacing a key that may still be in use.
  fs.writeFileSync(path.join(dir, `key-${id}.pem`), pem, { mode: 0o600, flag: 'wx' });
  return { id, rank, x };
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { rank: { type: 'string' }, dir: { type: 'string' } },
    strict: true,
  });
  const rank = values.rank === undefined ? undefined : Number(values.rank);
  const dir = values.dir ?? defaultKeyDir();
  const entry = generateKey({ rank, dir });
  console.log(JSON.stringify(entry));
  console.error(`Private key written to ${path.join(dir, `key-${entry.id}.pem`)}`);
  console.error('Keep that file private and back it up offline. Paste the JSON line above into NOTICE_PUBLIC_KEYS.');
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
    console.error(`keygen failed: ${e.message}`);
    process.exitCode = 1;
  }
}
