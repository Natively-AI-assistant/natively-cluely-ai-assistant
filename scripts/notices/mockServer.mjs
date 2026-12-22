// A local stand-in for GET /v1/notices and POST /v1/notices/events, for a
// development run of the app.
//
//   node scripts/notices/mockServer.mjs --envelopes <folder> [--port 0]
//        [--interval-s 3600] [--gap-h 24] [--images <folder>]
//
// Every *.json file in the folder is one signed envelope (what sign.mjs
// writes). The folder is read again on every request, so you can add or edit
// a file while the app runs. Listens on 127.0.0.1 only and prints one JSON
// line when ready: {"type":"listening","port":N,"url":"http://127.0.0.1:N/v1/notices"}.
// Events the app posts are printed to stdout, one JSON line each.
//
// Run the dev app with NATIVELY_NOTICES_URL set to that url, and with
// NATIVELY_NOTICES_TEST_KEYS pointing at a file with the public key that signed
// the envelopes (the app trusts nothing else). Pictures are not served here:
// they must come from the one bucket origin the app allows, so a dev run uses a
// payload without pictures, or one with a picture uploaded for real.
//
// With --images <folder> it also serves that folder's pictures under
// /notice-images/<sha256>.<png|jpg|webp>, the name sign.mjs gives a picture,
// found by the hash of each file's bytes (so hero.png in the folder answers to
// its own hash). The ready line then carries imageBase: sign with
// --images <folder> --image-base <imageBase> and run the dev app with
// NATIVELY_NOTICES_IMAGE_BASE=<imageBase>. A packaged app never accepts it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { imageExtFor } from './imageType.mjs';

const MAX_EVENT_BODY = 256 * 1024;
export const IMAGE_PATH = '/notice-images/';
const IMAGE_NAME_RE = /^([0-9a-f]{64})\.(png|jpg|webp)$/;
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** The picture in `dir` whose bytes hash to `sha` and sniff as `ext`, or null. */
function findPicture(dir, sha, ext) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    const bytes = fs.readFileSync(full);
    if (bytes.length > 4 * 1024 * 1024) continue;
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha) continue;
    return imageExtFor(bytes) === ext ? bytes : null;
  }
  return null;
}

function readEnvelopes(dir) {
  const names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json')).sort();
  const files = [];
  for (const name of names) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    try {
      files.push({ name, text, envelope: JSON.parse(text) });
    } catch {
      throw new Error(`${name} is not valid JSON`);
    }
  }
  return files;
}

function etagFor(files, intervalS, gapH) {
  const h = crypto.createHash('sha256');
  h.update(`${intervalS}:${gapH}\n`);
  for (const f of files) h.update(`${f.name}\0${f.text}\0`);
  return `"${h.digest('hex').slice(0, 32)}"`;
}

function matches(header, etag) {
  if (typeof header !== 'string') return false;
  return header.split(',').map((s) => s.trim()).some((t) => t === '*' || t === etag || t === `W/${etag}`);
}

/**
 * @param {{ envelopesDir: string, imagesDir?: string, intervalS?: number, gapH?: number, log?: (line: object) => void }} opts
 * @returns {http.Server}
 */
export function createMockServer({ envelopesDir, imagesDir, intervalS = 3600, gapH = 24, log = () => {} }) {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const send = (status, headers, body) => {
      res.writeHead(status, headers);
      res.end(body);
    };

    if (req.method === 'GET' && pathname === '/v1/notices') {
      let files;
      try {
        files = readEnvelopes(envelopesDir);
      } catch (e) {
        send(500, { 'content-type': 'application/json' }, JSON.stringify({ error: e.message }));
        return;
      }
      const etag = etagFor(files, intervalS, gapH);
      const common = {
        etag,
        'cache-control': 'private, no-cache',
        'x-next-check-after': String(intervalS),
        'x-global-gap-hours': String(gapH),
      };
      if (matches(req.headers['if-none-match'], etag)) {
        send(304, common);
        return;
      }
      send(200, { ...common, 'content-type': 'application/json' }, JSON.stringify({
        v: 1,
        campaigns: files.map((f) => f.envelope),
        next_check_after_s: intervalS,
        global_gap_hours: gapH,
      }));
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/notices/events') {
      const chunks = [];
      let size = 0;
      let refused = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_EVENT_BODY) {
          if (!refused) {
            refused = true;
            send(413, { 'content-type': 'application/json' }, JSON.stringify({ error: 'too large' }));
          }
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (refused) return;
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
        if (!body || !Array.isArray(body.events)) {
          send(400, { 'content-type': 'application/json' }, JSON.stringify({ error: 'expected {events:[...]}' }));
          return;
        }
        log({ type: 'events', count: body.events.length, events: body.events });
        send(202, { 'content-type': 'application/json' }, JSON.stringify({ ok: true, accepted: body.events.length }));
      });
      return;
    }

    if (req.method === 'GET' && imagesDir && pathname.startsWith(IMAGE_PATH)) {
      const m = IMAGE_NAME_RE.exec(pathname.slice(IMAGE_PATH.length));
      let bytes = null;
      try { bytes = m ? findPicture(imagesDir, m[1], m[2]) : null; } catch { bytes = null; }
      if (bytes) {
        send(200, { 'content-type': MIME_BY_EXT[m[2]], 'content-length': String(bytes.length), 'cache-control': 'no-cache' }, bytes);
        return;
      }
    }

    send(404, { 'content-type': 'application/json' }, JSON.stringify({ error: 'not found' }));
  });
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      envelopes: { type: 'string' },
      port: { type: 'string', default: '0' },
      'interval-s': { type: 'string', default: '3600' },
      'gap-h': { type: 'string', default: '24' },
      images: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!values.envelopes) throw new Error('usage: mockServer.mjs --envelopes <folder> [--port 0] [--interval-s 3600] [--gap-h 24] [--images <folder>]');
  const dir = path.resolve(values.envelopes);
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${dir} is not a folder`);
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be 0 to 65535');
  const intervalS = Number(values['interval-s']);
  const gapH = Number(values['gap-h']);
  if (!Number.isInteger(intervalS) || intervalS < 1 || !Number.isInteger(gapH) || gapH < 1) {
    throw new Error('--interval-s and --gap-h must be whole numbers of 1 or more');
  }
  const imagesDir = values.images ? path.resolve(values.images) : undefined;
  if (imagesDir && !fs.statSync(imagesDir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${imagesDir} is not a folder`);
  const server = createMockServer({
    envelopesDir: dir, imagesDir, intervalS, gapH,
    log: (line) => process.stdout.write(`${JSON.stringify(line)}\n`),
  });
  server.listen(port, '127.0.0.1', () => {
    const p = server.address().port;
    const ready = { type: 'listening', port: p, url: `http://127.0.0.1:${p}/v1/notices` };
    if (imagesDir) ready.imageBase = `http://127.0.0.1:${p}${IMAGE_PATH}`;
    process.stdout.write(`${JSON.stringify(ready)}\n`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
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
    console.error(`mock server failed: ${e.message}`);
    process.exitCode = 1;
  }
}
