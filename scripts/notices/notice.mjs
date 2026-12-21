// Admin CLI for server notices (talks to natively-api; see README.md).
//
//   node scripts/notices/notice.mjs upload-image <file>
//   node scripts/notices/notice.mjs create <envelope.json> <audience.json> [--test]
//   node scripts/notices/notice.mjs update <id> [--envelope <file>] [--audience <file>]
//   node scripts/notices/notice.mjs status <id> draft|test|live|stopped
//   node scripts/notices/notice.mjs list
//   node scripts/notices/notice.mjs count <id>
//   node scripts/notices/notice.mjs stats <id> [--include-test]
//   node scripts/notices/notice.mjs settings [--interval-s <3600..604800>] [--gap-h <1..720>]
//
// Environment: NATIVELY_ADMIN_SECRET (required, never printed) and
// NATIVELY_API_URL (default https://api.natively.software). Prints the
// server's answer as JSON. Node only, so it runs the same on macOS and Windows.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { sniffImageType } from './imageType.mjs';

export const DEFAULT_API_URL = 'https://api.natively.software';
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const STATUSES = Object.freeze(['draft', 'test', 'live', 'stopped']);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const INTERVAL_MIN = 3600;
const INTERVAL_MAX = 604800;
const GAP_MIN = 1;
const GAP_MAX = 720;

// The one shared sniffer (imageType.mjs), re-exported for existing callers.
export { sniffImageType };

function baseUrl(env) {
  const raw = (env.NATIVELY_API_URL ?? '').trim() || DEFAULT_API_URL;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('NATIVELY_API_URL is not a valid address');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('NATIVELY_API_URL must start with https:// (plain http is allowed only for localhost or 127.0.0.1)');
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

function needId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('a campaign id is required (letters, digits, - and _ only)');
  return id;
}

function readJsonObject(file, what) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${what} file ${file}: ${e.code === 'ENOENT' ? 'not found' : 'not valid JSON'}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${what} file ${file}: must contain one JSON object`);
  }
  return parsed;
}

function wholeNumber(text, name, min, max) {
  if (typeof text !== 'string' || !/^\d+$/.test(text)) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  const n = Number(text);
  if (n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

function parse(args, options, allowPositionals = true) {
  try {
    return parseArgs({ args, options, allowPositionals, strict: true });
  } catch (e) {
    throw new Error(e.message);
  }
}

/**
 * Builds the HTTP request for a command. Reads local files the command names,
 * never touches the network.
 * @param {string} command
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {{ method: string, url: string, headers: Record<string,string>, body: string | null }}
 */
export function buildRequest(command, args, env) {
  const secret = (env.NATIVELY_ADMIN_SECRET ?? '').trim();
  if (!secret) throw new Error('NATIVELY_ADMIN_SECRET is not set (export it in your shell; this tool never prints it)');
  const base = baseUrl(env);
  const make = (method, route, body) => ({
    method,
    url: `${base}${route}`,
    headers: body === undefined
      ? { 'x-admin-secret': secret }
      : { 'x-admin-secret': secret, 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
  });

  switch (command) {
    case 'upload-image': {
      const { positionals } = parse(args, {});
      if (positionals.length !== 1) throw new Error('usage: upload-image <file>');
      const bytes = fs.readFileSync(positionals[0]);
      const type = sniffImageType(bytes);
      if (!type) throw new Error('the file is not a PNG, JPEG or WebP picture (checked by its bytes, not its name)');
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`the picture is ${bytes.length} bytes; the limit is 1 MiB (${MAX_IMAGE_BYTES} bytes)`);
      return make('POST', '/admin/notices/images', { content_base64: bytes.toString('base64'), content_type: type });
    }
    case 'create': {
      const { positionals, values } = parse(args, { test: { type: 'boolean' } });
      if (positionals.length !== 2) throw new Error('usage: create <envelope.json> <audience.json> [--test]');
      const envelope = readJsonObject(positionals[0], 'envelope');
      const audience = readJsonObject(positionals[1], 'audience');
      return make('POST', '/admin/notices', { envelope, audience, status: values.test ? 'test' : 'draft' });
    }
    case 'update': {
      const { positionals, values } = parse(args, { envelope: { type: 'string' }, audience: { type: 'string' } });
      if (positionals.length !== 1) throw new Error('usage: update <id> [--envelope <file>] [--audience <file>]');
      const id = needId(positionals[0]);
      if (!values.envelope && !values.audience) throw new Error('update needs --envelope or --audience (or both)');
      const body = {};
      if (values.envelope) body.envelope = readJsonObject(values.envelope, 'envelope');
      if (values.audience) body.audience = readJsonObject(values.audience, 'audience');
      return make('PUT', `/admin/notices/${id}`, body);
    }
    case 'status': {
      const { positionals } = parse(args, {});
      if (positionals.length !== 2) throw new Error('usage: status <id> draft|test|live|stopped');
      const id = needId(positionals[0]);
      if (!STATUSES.includes(positionals[1])) throw new Error('status must be draft, test, live or stopped');
      return make('POST', `/admin/notices/${id}/status`, { status: positionals[1] });
    }
    case 'list': {
      parse(args, {}, false);
      return make('GET', '/admin/notices');
    }
    case 'count': {
      const { positionals } = parse(args, {});
      if (positionals.length !== 1) throw new Error('usage: count <id>');
      return make('GET', `/admin/notices/${needId(positionals[0])}/audience-count`);
    }
    case 'stats': {
      // Events sent while the campaign was a test (the tester's own showings)
      // are left out unless --include-test is given.
      const { positionals, values } = parse(args, { 'include-test': { type: 'boolean' } });
      if (positionals.length !== 1) throw new Error('usage: stats <id> [--include-test]');
      const id = needId(positionals[0]);
      return make('GET', `/admin/notices/${id}/stats${values['include-test'] ? '?include_test=1' : ''}`);
    }
    case 'settings': {
      const { values } = parse(args, { 'interval-s': { type: 'string' }, 'gap-h': { type: 'string' } }, false);
      const body = {};
      if (values['interval-s'] !== undefined) body.next_check_after_s = wholeNumber(values['interval-s'], '--interval-s', INTERVAL_MIN, INTERVAL_MAX);
      if (values['gap-h'] !== undefined) body.global_gap_hours = wholeNumber(values['gap-h'], '--gap-h', GAP_MIN, GAP_MAX);
      if (Object.keys(body).length === 0) throw new Error('settings needs --interval-s or --gap-h (or both)');
      return make('PUT', '/admin/notices/settings', body);
    }
    default:
      throw new Error(`unknown command "${command}". Commands: upload-image, create, update, status, list, count, stats, settings`);
  }
}

async function main(argv, env) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(`${fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')}\n`);
    return;
  }
  const req = buildRequest(command, rest, env);
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body ?? undefined,
    redirect: 'error', // a redirect would carry the admin header elsewhere
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!res.ok) {
    process.stderr.write(`${JSON.stringify({ error: { status: res.status, body: parsed } }, null, 2)}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify(parsed, null, 2)}\n`);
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
  main(process.argv.slice(2), process.env).catch((e) => {
    console.error(`notice failed: ${e.message}`);
    process.exitCode = 1;
  });
}
