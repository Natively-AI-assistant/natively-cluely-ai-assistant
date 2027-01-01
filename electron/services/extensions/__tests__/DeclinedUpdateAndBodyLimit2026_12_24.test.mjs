// An extension update the user declines (2026-12-24).
//
// Staging copied the new version straight over the installed one, and the trust
// prompt came after it. "Cancel" left the new code in place under the old record:
// still enabled, still with the permissions given to the old version, and run at
// the next start.
//
// Also: the 32 MB limit of an extension's fetch() was checked after the whole
// body had been read into the main process, when the server sent no length.
//
// The real installer, registry and manager; the extension's process is a stand-in.
// Paths go through node:path, no platform branch.
//
// Run: npm run build:electron && node --test electron/services/extensions/__tests__/DeclinedUpdateAndBodyLimit2026_12_24.test.mjs

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(__dirname, '../../../../dist-electron/electron/services/extensions', p));
const { stageFromDirectory } = dist('ExtensionInstaller.js');
const { ExtensionManager } = dist('ExtensionManager.js');
const { ExtensionRegistry } = dist('ExtensionRegistry.js');
const { ModelStore } = dist('ModelStore.js');
const { createExtensionHost, MAX_BROKERED_BODY_BYTES } = dist('ExtensionHost.js');

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-update-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const ID = 'demo-reranker';

function source(version, permissions = ['filesystem.models']) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), `/* code of ${version} */`);
  fs.writeFileSync(path.join(dir, `only-in-${version}.txt`), '');
  fs.writeFileSync(path.join(dir, 'extension.json'), JSON.stringify({
    id: ID, name: 'Demo', version, apiVersion: '1', type: 'reranker', entrypoint: 'dist/index.js',
    author: 'x', homepage: 'https://example.com/x', engines: { natively: '>=2.8.0' }, permissions, models: [],
  }));
  return dir;
}

function setup() {
  const root = tmp();
  const log = [];
  const s = { root, log, agrees: true };
  s.manager = new ExtensionManager({
    registry: new ExtensionRegistry({ filePath: path.join(root, 'registry.json'), appVersion: '3.3.3', rootOverride: root }),
    modelStore: new ModelStore({ rootOverride: root, ledger: { hasAcknowledged: () => true } }),
    appVersion: '3.3.3', rootOverride: root, logger: quiet,
    confirmInstall: async () => { log.push(`asked, installed: ${s.code()}`); return s.agrees; },
    createHost: (o) => ({
      start: async () => { log.push(`runs ${fs.readFileSync(path.join(o.extensionDir, o.manifest.entrypoint), 'utf8')}`); },
      stop: async () => { log.push(`stops, installed: ${s.code()}`); },
      rerank: async () => null,
    }),
  });
  const installed = path.join(root, 'extensions', ID);
  s.code = () => { try { return fs.readFileSync(path.join(installed, 'dist', 'index.js'), 'utf8'); } catch { return 'nothing'; } };
  s.files = () => fs.readdirSync(installed).filter((f) => f.startsWith('only-in'));
  s.leftovers = () => { try { return fs.readdirSync(path.join(root, 'extensions', '.staged')); } catch { return []; } };
  s.install = async (dir) => {
    const staged = stageFromDirectory(dir, { rootOverride: root });
    assert.equal(staged.ok, true, staged.errors?.join());
    return s.manager.install({ manifestJson: staged.manifestJson, source: 'local', payloadDir: staged.payloadDir });
  };
  return s;
}

describe('an update', () => {
  test('that is declined changes nothing', async () => {
    const s = setup();
    assert.equal((await s.install(source('1.0.0'))).ok, true);
    s.manager.enable(ID);
    s.agrees = false;
    const result = await s.install(source('2.0.0', ['filesystem.models', 'process.spawn']));
    assert.equal(result.ok, false);
    assert.equal(s.code(), '/* code of 1.0.0 */');
    assert.deepEqual(s.leftovers(), []);
    s.log.length = 0;
    await s.manager.load(ID);
    assert.deepEqual(s.log, ['runs /* code of 1.0.0 */']);
  });

  test('that was declined under 3.3.3, which had put it in place already, does not run (2026-12-25)', async () => {
    const s = setup();
    await s.install(source('1.0.0'));
    s.manager.enable(ID);
    fs.cpSync(source('2.0.0', ['filesystem.models', 'process.spawn']), path.join(s.root, 'extensions', ID), { recursive: true });
    s.log.length = 0;
    assert.equal(await s.manager.load(ID), null);
    assert.deepEqual(s.log, []);
    // Agreed to now, it runs.
    assert.equal((await s.install(source('2.0.0'))).ok, true);
    s.manager.enable(ID);
    s.log.length = 0;
    await s.manager.load(ID);
    assert.deepEqual(s.log, ['runs /* code of 2.0.0 */']);
  });

  test('that is accepted replaces the version, which is stopped first', async () => {
    const s = setup();
    await s.install(source('1.0.0'));
    s.manager.enable(ID);
    await s.manager.load(ID);
    s.log.length = 0;
    const result = await s.install(source('2.0.0'));
    assert.equal(result.ok, true, result.errors?.join());
    assert.deepEqual(s.log, ['asked, installed: /* code of 1.0.0 */', 'stops, installed: /* code of 1.0.0 */']);
    assert.equal(s.code(), '/* code of 2.0.0 */');
    assert.deepEqual(s.files(), ['only-in-2.0.0.txt'], 'nothing of the old version is mixed in');
    assert.deepEqual(s.leftovers(), []);
    assert.equal(s.manager.get(ID).manifest.version, '2.0.0');
    assert.deepEqual(s.manager.running(), []);
  });
});

// 2026-12-25. Windows refuses to rename a folder while a virus scanner reads one of its files,
// which it does right after they were copied. The locks are simulated: `refuse` says which
// renames fail, and how often.
describe('an update while something holds its files', () => {
  async function update(refuse, also = {}) {
    const s = setup();
    await s.install(source('1.0.0'));
    s.manager.enable(ID);
    await s.manager.load(ID);
    s.log.length = 0;
    const { renameSync, cpSync } = fs;
    let tries = 0;
    fs.renameSync = (from, to) => {
      if (fs.statSync(from).isDirectory() && refuse({ from: path.basename(from), to: path.basename(to), n: ++tries })) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      return renameSync(from, to);
    };
    if (also.copyFails) fs.cpSync = (from, to, options) => { if (also.copyFails === 'the new version' && path.basename(from).startsWith('.replaced')) return cpSync(from, to, options); fs.mkdirSync(to, { recursive: true }); throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
    try { s.result = await s.install(source('2.0.0')); } finally { Object.assign(fs, { renameSync, cpSync }); }
    await new Promise((r) => setTimeout(r, 5));
    return s;
  }
  const isUpdated = (s) => {
    assert.equal(s.result.ok, true, s.result.errors?.join());
    assert.equal(s.code(), '/* code of 2.0.0 */');
    assert.deepEqual([s.files(), s.leftovers(), s.manager.get(ID).manifest.version], [['only-in-2.0.0.txt'], [], '2.0.0']);
  };
  const isAsBefore = (s) => {
    assert.equal(s.result.ok, false);
    assert.equal(s.code(), '/* code of 1.0.0 */');
    assert.deepEqual([s.files(), s.leftovers()], [['only-in-1.0.0.txt'], []]);
    assert.deepEqual([s.manager.get(ID).manifest.version, s.manager.get(ID).enabled, s.manager.running()], ['1.0.0', true, [ID]]);
  };

  test('for a moment: the update waits for it', async () => isUpdated(await update(({ n }) => n <= 2)));
  test('for long: the new files are copied instead', async () => isUpdated(await update(({ to }) => to === ID)));
  test('the version in use cannot step aside: it stays, and runs again', async () => isAsBefore(await update(({ from }) => from === ID)));
  test('nor be copied: the version in use comes back, and runs again', async () => {
    let refused = 0;
    isAsBefore(await update(({ from, to }) => to === ID && !from.startsWith('.replaced') && ++refused > 0, { copyFails: true }));
    assert.ok(refused > 1);
  });
  test('nor what was copied be taken away again: the version in use comes back all the same (2026-12-26)', async () => {
    const { rmSync } = fs;
    let held = 0;
    // The scanner holds a file of the half copied version: that folder can be written into, but not deleted or replaced.
    fs.rmSync = (dir, options) => {
      if (path.basename(dir) === ID && path.basename(path.dirname(dir)) === 'extensions') { held++; throw Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' }); }
      return rmSync(dir, options);
    };
    let s;
    try { s = await update(({ to }) => to === ID, { copyFails: 'the new version' }); } finally { fs.rmSync = rmSync; }
    assert.ok(held > 0);
    isAsBefore(s);
  });
});

test('a first install that is declined leaves nothing', async () => {
  const s = setup();
  s.agrees = false;
  assert.equal((await s.install(source('1.0.0'))).ok, false);
  assert.equal(s.code(), 'nothing');
  assert.deepEqual(s.leftovers(), []);
});

test('a folder that was not staged is never deleted or moved', async () => {
  const s = setup();
  const dir = source('1.0.0');
  s.agrees = false;
  await s.manager.install({ manifestJson: JSON.parse(fs.readFileSync(path.join(dir, 'extension.json'), 'utf8')), source: 'local', payloadDir: dir });
  assert.ok(fs.existsSync(path.join(dir, 'dist', 'index.js')));
});

test('a body without a length is read up to the limit, not to its end', async () => {
  const MB = 1024 * 1024;
  const dir = tmp();
  const host = createExtensionHost({
    manifest: { id: 'probe', name: 'P', version: '1.0.0', apiVersion: '1', type: 'reranker', entrypoint: 'dist/index.js', author: 'a', homepage: 'https://x.example', engines: { natively: '*' }, permissions: ['network.remote'], allowedHosts: ['api.example.com'], models: [] },
    extensionDir: dir, modelDir: dir, broker: { decide: () => ({ allowed: true, reason: '' }) }, config: {}, logger: quiet, onCrash: () => {},
  });
  const ask = (total) => {
    let sent = 0, cancelled = false;
    globalThis.fetch = async () => new Response(new ReadableStream({
      pull(c) { if (sent >= total) return c.close(); sent++; c.enqueue(new Uint8Array(MB).fill(7)); },
      cancel() { cancelled = true; },
    }));
    return host.performBrokeredWork({ request: { kind: 'network.connect', host: 'api.example.com', port: 443 }, payload: { url: 'https://api.example.com/x' } })
      .then((r) => ({ bytes: Buffer.from(r.bodyBase64, 'base64') }), (e) => ({ error: e.message }))
      .then((r) => ({ ...r, sent, cancelled }));
  };
  const realFetch = globalThis.fetch;
  try {
    const big = await ask(200);
    assert.match(big.error, /32\s*MB|33554432-byte/);
    assert.ok(big.sent <= MAX_BROKERED_BODY_BYTES / MB + 3, `${big.sent} MB read`);
    assert.ok(big.cancelled, 'the download is stopped');
    const small = await ask(3);
    assert.equal(small.bytes.length, 3 * MB);
    assert.ok(small.bytes.every((b) => b === 7));
    globalThis.fetch = async () => new Response(null, { status: 204 });
    const none = await host.performBrokeredWork({ request: { kind: 'network.connect', host: 'api.example.com', port: 443 }, payload: { url: 'https://api.example.com/x' } });
    assert.deepEqual([none.status, none.bodyBase64], [204, '']);
  } finally { globalThis.fetch = realFetch; }
});
