// The main process does not load the local models' libraries, nor the image library, at
// launch (2026-12-25). The start-up check imported Transformers.js, the ONNX engine and
// sharp only to see whether they are there: 36 MB kept for good and 60 to 95 ms of
// standstill just after the window appears. It looks for them now, for both systems.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.NATIVELY_TEST_IPC_ROOT || path.join(HERE, '../../..'));
const SERVICES = path.join(ROOT, 'dist-electron/electron/services');
const room = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-start-'));
after(() => fs.rmSync(room, { recursive: true, force: true }));

/** Runs the start-up check in a process of its own, as main.ts does; what it found and which libraries it left loaded. */
function startupCheck(env = {}) {
  const script = path.join(room, 'run.cjs');
  fs.writeFileSync(script, `
    const Module = require('module'); const load = Module._load;
    Module._load = function (request, ...rest) {
      if (request === 'electron') return { app: { getAppPath: () => ${JSON.stringify(ROOT)}, getPath: () => ${JSON.stringify(room)}, isPackaged: false, isReady: () => true, on() {} }, BrowserWindow: { getAllWindows: () => [] } };
      return load.call(this, request, ...rest);
    };
    console.log = console.warn = () => {};
    require(${JSON.stringify(path.join(SERVICES, 'LocalFallbackPreflight.js'))}).runLocalFallbackPreflight({ ollamaSelected: false }).then((result) => {
      process.report.excludeNetwork = true;
      const libraries = process.report.getReport().sharedObjects.map((file) => file.replace(/.*[\\\\/]/, '')).filter((file) => /onnxruntime|vips|sharp/i.test(file));
      require('fs').writeSync(1, JSON.stringify({ checks: result.checks, libraries }) + '\\n');
      process.exit(0);
    });`);
  const out = execFileSync(process.execPath, [script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NATIVELY_TEST_USERDATA: room, ...env }, encoding: 'utf8', timeout: 60_000 });
  return JSON.parse(out.trim().split('\n').pop());
}

test('the start-up check finds the packages without loading them', () => {
  const { checks, libraries } = startupCheck();
  assert.deepEqual(libraries, []);
  const packages = checks.filter((c) => /transformers|onnxruntime/.test(c.id));
  assert.equal(packages.length, 3);
  assert.deepEqual(packages.filter((c) => !c.ok), []);
});

test('the release smoke test still loads them', () => {
  const { checks, libraries } = startupCheck({ NATIVELY_PREFLIGHT_LOAD: '1' });
  assert.ok(libraries.some((file) => /onnxruntime/.test(file)), String(libraries));
  assert.deepEqual(checks.filter((c) => /transformers|onnxruntime/.test(c.id) && !c.ok), []);
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts/smoke-packaged-local-fallback.mjs'), 'utf8'), /env\.NATIVELY_PREFLIGHT_LOAD = '1'/);
});

test('a missing package, or one without the library for this system and CPU, is told', async () => {
  // The compiled check in a folder with node_modules of its own.
  const app = path.join(room, 'app');
  const engine = (platform, arch) => path.join(app, 'node_modules/onnxruntime-node/bin/napi-v6', platform, arch);
  for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64']]) {
    fs.mkdirSync(engine(platform, arch), { recursive: true });
    fs.writeFileSync(path.join(engine(platform, arch), 'onnxruntime_binding.node'), '');
  }
  fs.writeFileSync(path.join(app, 'node_modules/onnxruntime-node/package.json'), '{}');
  fs.copyFileSync(path.join(SERVICES, 'LocalFallbackAssets.js'), path.join(app, 'assets.cjs'));
  const Module = createRequire(import.meta.url)('module'); const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'electron' ? { app: { getAppPath: () => app } } : load.call(this, request, ...rest); };
  const { checkPackage } = createRequire(import.meta.url)(path.join(app, 'assets.cjs'));
  Module._load = load;
  const ok = async (...args) => (await checkPackage('onnxruntime-node', 'onnxruntime_binding.node', ...args)).ok;
  assert.deepEqual([await ok('darwin', 'arm64'), await ok('win32', 'x64')], [true, true]);
  assert.deepEqual([await ok('darwin', 'x64'), await ok('win32', 'ia32')], [false, false], 'installed for another CPU only');
  assert.deepEqual(await checkPackage('no-such-package-anywhere'), { ok: false, message: "Cannot find package 'no-such-package-anywhere'" });
});

test('in the installed app, missing files of the built-in search model are told', () => {
  // The filter looked for the previous model's name ("minilm") and found nothing to judge.
  const preflight = fs.readFileSync(path.join(ROOT, 'electron/services/LocalFallbackPreflight.ts'), 'utf8');
  const prefix = preflight.match(/const embeddingModelOk = .*startsWith\('asset:([\w-]+)'\)/)?.[1];
  const ids = [...fs.readFileSync(path.join(ROOT, 'electron/services/LocalFallbackAssets.ts'), 'utf8').matchAll(/\{ id: '([\w-]+)', kind: 'model_file'/g)].map((m) => m[1]);
  assert.equal(ids.filter((id) => id.startsWith(prefix)).length, 4, `${prefix}: ${ids}`);
});

test('main.js loads the image library with the first picture', () => {
  const sources = fs.readdirSync(path.join(ROOT, 'electron'), { recursive: true }).map(String).filter((file) => /\.ts$/.test(file) && !/__tests__/.test(file));
  const direct = sources.filter((file) => /^import (?!type\b)[^;\n]*from ['"]sharp['"]/m.test(fs.readFileSync(path.join(ROOT, 'electron', file), 'utf8')));
  assert.deepEqual(direct, [], 'import it from electron/utils/lazySharp instead');
});
