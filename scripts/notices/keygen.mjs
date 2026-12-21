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

/**
 * The key folder holds private keys: owner only. Creates it with mode 0700
 * (set explicitly, so the umask cannot widen it), and on macOS and Linux
 * warns when an existing folder can be read or entered by group or others.
 * On Windows the POSIX mode bits say nothing (access is decided by ACLs; a
 * folder under the user's profile is private to that user by default), so
 * nothing is checked there. `platform` and `warn` are injectable for tests.
 * @returns {{ created: boolean, mode: number | null, warned: boolean }}
 */
export function ensureKeyDir(dir, { platform = process.platform, warn = (m) => console.error(m) } = {}) {
  const existed = fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existed && platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch { /* checked below */ }
  }
  const r = checkKeyDir(dir, { platform, warn });
  return { created: !existed, ...r };
}

/** Warns (never throws) when the key folder is open to group or others. See ensureKeyDir. */
export function checkKeyDir(dir, { platform = process.platform, warn = (m) => console.error(m) } = {}) {
  if (platform === 'win32') return { mode: null, warned: false };
  let mode;
  try { mode = fs.statSync(dir).mode & 0o777; } catch { return { mode: null, warned: false }; }
  if ((mode & 0o077) === 0) return { mode, warned: false };
  warn(`Warning: the key folder ${dir} is readable by other users (mode ${mode.toString(8).padStart(3, '0')}). Make it private: chmod 700 "${dir}"`);
  return { mode, warned: true };
}

/** id = first 16 hex characters of sha256 over the raw 32-byte public key. */
export function keyIdFromX(x) {
  return crypto.createHash('sha256').update(Buffer.from(x, 'base64url')).digest('hex').slice(0, 16);
}

/**
 * @param {{ rank: number, dir?: string, keyPair?: { publicKey: crypto.KeyObject, privateKey: crypto.KeyObject }, platform?: string, warn?: (m: string) => void }} opts
 *   keyPair exists so tests can force a collision; normal callers leave it out.
 *   platform and warn are for the key folder check (ensureKeyDir), tests only.
 * @returns {{ id: string, rank: number, x: string }}
 */
export function generateKey({ rank, dir = defaultKeyDir(), keyPair, platform, warn } = {}) {
  if (!Number.isInteger(rank) || rank < 1) {
    throw new Error('rank must be a whole number of 1 or more (1 = current key, 2 = next key)');
  }
  const { publicKey, privateKey } = keyPair ?? crypto.generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x;
  const id = keyIdFromX(x);
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  ensureKeyDir(dir, { platform, warn });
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
