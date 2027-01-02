// The packaged-app gate must refuse a package that cannot run a GGUF model.
//
// THE GAPS (reproduced 2026-10-09 on fake macOS and Windows packages before any
// fix; the gate exited 0 for every one of them):
//
//   - no GGUF reranker worker under app.asar.unpacked;
//   - no llama.cpp runtime for the target at all, or only another OS's;
//   - a package.json in node-llama-cpp's import closure that is not valid JSON.
//     The walk skipped it silently, so everything BELOW it went unchecked.
//
// What it already caught, and still must: a dependency of node-llama-cpp that
// is absent from the unpacked tree (the "Cannot find package 'chalk'" failure
// that shipped in 2.9.2 on Windows).
//
// Every case builds a complete fake package and then breaks exactly one thing,
// so a failure names its cause. The runtime layout below is written out by hand
// from the published @node-llama-cpp/* 3.20.0 packages, NOT read back from the
// gate, so the two have to agree independently.
//
// Fixture based: no npm, no network. Both platform shapes run from either host.
// A fake tree is not a real package: release-macos.yml and build-smoke.yml run
// this same gate against the artifacts electron-builder actually produced.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as gate from '../verify-packaged-local-assets.mjs';
import { removeTreeWithLinks } from '../../electron/services/__tests__/isolatedDistTree.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '..', 'verify-packaged-local-assets.mjs');

const GGUF_WORKER = 'dist-electron/electron/rag/ggufRerankerWorker.js';

// node-llama-cpp resolves `bins/<name>/llama-addon.node` and refuses a folder
// with no `_nlcBuildMetadata.json` beside it (resolvePrebuiltBinaryPath). It
// finds the folder by importing the package, hence dist/index.js.
const RUNTIMES = {
  // One .app per CPU, each with its own (completePackage makes the Intel one unless told otherwise).
  darwin: ['mac-x64'],
  'darwin arm64': ['mac-arm64-metal'],
  // The CPU build. The Vulkan and CUDA packages only work with a matching GPU
  // and driver, so they are no substitute on a fresh PC.
  win32: ['win-x64'],
};
const runtimeFiles = (name) => [
  `node_modules/@node-llama-cpp/${name}/dist/index.js`,
  `node_modules/@node-llama-cpp/${name}/bins/${name}/llama-addon.node`,
];
const runtimeMetadata = (name) => `node_modules/@node-llama-cpp/${name}/bins/${name}/_nlcBuildMetadata.json`;
const runtimeManifest = (name) => `node_modules/@node-llama-cpp/${name}/package.json`;

function put(root, rel, body = 'x') {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

function putRuntime(unpacked, name) {
  for (const rel of runtimeFiles(name)) put(unpacked, rel);
  put(unpacked, runtimeMetadata(name), '{"buildOptions":{}}');
  put(unpacked, runtimeManifest(name), JSON.stringify({ name: `@node-llama-cpp/${name}`, version: '3.20.0' }));
}

// Written out by hand, like the runtimes above: what the app opens inside app.asar.
const PACKED = [
  'package.json', 'dist/index.html', 'dist-electron/build-info.json', 'dist-electron/electron/launch.js',
  'dist-electron/electron/main.js', 'dist-electron/electron/preload.js', 'dist-electron/electron/audio/riva_asr.proto',
  'dist-electron/electron/audio/fallback/capture.html', 'dist-electron/electron/audio/fallback/captureWindowPreload.js',
  'dist-electron/electron/services/documentTextThread.js',
];

// The libraries themselves, written out by hand from the published packages (the Windows ones: onnxruntime-node 1.22 and
// 1.24.3, @img/sharp-win32-x64 0.35.5, @napi-rs/canvas-win32-x64-msvc 0.1.80). build.files picks them by the building
// computer's system, so a Windows app packed on a Mac has none of the onnxruntime ones and must not pass.
const LIBRARIES = {
  darwin: [
    'node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/onnxruntime_binding.node',
    'node_modules/@napi-rs/canvas-darwin-x64/skia.darwin-x64.node',
    'node_modules/sqlite-vec-darwin-x64/vec0.dylib',
  ],
  win32: [
    'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node',
    'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',
    'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/DirectML.dll',
    'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/onnxruntime_binding.node',
    'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/onnxruntime.dll',
    'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node',
    'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
    'node_modules/sqlite-vec-windows-x64/vec0.dll',
  ],
};

/** An app.asar whose header lists `files`. Each holds the same two bytes, an empty JSON object: the gate reads the manifests. */
function putAsar(unpacked, files) {
  const tree = { files: {} };
  for (const rel of files) {
    const parts = rel.split('/');
    const name = parts.pop();
    parts.reduce((node, part) => (node.files[part] ??= { files: {} }), tree).files[name] = { size: 2, offset: '0' };
  }
  const json = Buffer.from(JSON.stringify(tree));
  const head = Buffer.alloc(16);
  [4, json.length + 8, json.length + 4, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4));
  fs.writeFileSync(path.join(path.dirname(unpacked), 'app.asar'), Buffer.concat([head, json, Buffer.from('{}')]));
}

// The gate reads the main executable's Mach-O header to tell the arm64 .app from the Intel one.
const CPU_TYPE_ARM64 = 0x0100000c;
const CPU_TYPE_X86_64 = 0x01000007;

/** A thin 64-bit Mach-O header for Contents/MacOS/X. */
function putThinExecutable(app, cpuType) {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cpuType, 4);
  put(path.join(app, 'Contents', 'MacOS'), 'X', header);
}

/** A fake package that satisfies every requirement (but the arm64 app's Parakeet helper), for `platform`. */
function completePackage(t, platform, arch = 'x64') {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-package-gate-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const app = platform === 'darwin' ? path.join(top, 'X.app') : path.join(top, 'win-unpacked');
  const resources = platform === 'darwin' ? path.join(app, 'Contents', 'Resources') : path.join(app, 'resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');

  for (const rel of gate.REQUIRED_MODEL_FILES) put(path.join(resources, 'models'), rel);
  for (const dir of gate.REQUIRED_PACKAGE_DIRS) put(unpacked, `${dir}/package.json`, '{}');
  const native = platform === 'darwin'
    ? gate.REQUIRED_UNPACKED_NATIVE_DARWIN[arch]
    : [...gate.REQUIRED_UNPACKED_NATIVE_WIN32, ...gate.REQUIRED_UNPACKED_NATIVE_WIN32_ANY.map((any) => any[0])];
  // An entry that names a DIRECTORY other entries live in (onnxruntime-node's
  // win32 bin folder, which also holds the Visual C++ runtime DLLs) exists as
  // soon as those are written — writing it as a file would block them.
  const nativeAll = [...gate.REQUIRED_UNPACKED_NATIVE_COMMON, ...native];
  for (const rel of nativeAll) {
    if (nativeAll.some((other) => other.startsWith(`${rel}/`))) continue;
    put(unpacked, rel);
  }
  for (const rel of gate.REQUIRED_WORKER_FILES) put(unpacked, rel);
  put(unpacked, GGUF_WORKER);
  if (platform === 'darwin') {
    fs.chmodSync(put(resources, `apple-speech/${gate.APPLE_SPEECH_HELPER}`), 0o755);
    putThinExecutable(app, arch === 'arm64' ? CPU_TYPE_ARM64 : CPU_TYPE_X86_64);
  }

  // node-llama-cpp -> chalk -> ansi-x, plus an optional package for another OS
  // that is legitimately not installed.
  put(unpacked, 'node_modules/node-llama-cpp/package.json', JSON.stringify({
    name: 'node-llama-cpp',
    version: '3.20.0',
    dependencies: { chalk: '*' },
    optionalDependencies: { '@node-llama-cpp/linux-x64': '*' },
  }));
  put(unpacked, 'node_modules/chalk/package.json', JSON.stringify({ name: 'chalk', dependencies: { 'ansi-x': '*' } }));
  put(unpacked, 'node_modules/ansi-x/package.json', JSON.stringify({ name: 'ansi-x' }));
  for (const name of RUNTIMES[arch === 'arm64' ? `${platform} arm64` : platform]) putRuntime(unpacked, name);
  putAsar(unpacked, PACKED);

  return { app, unpacked };
}

function runGate(app, platform) {
  const result = spawnSync(process.execPath, [SCRIPT, '--app', app, '--platform', platform], { encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const remove = (unpacked, rel) => fs.rmSync(path.join(unpacked, ...rel.split('/')), { recursive: true, force: true });

for (const platform of ['darwin', 'win32']) {
  const [firstRuntime] = RUNTIMES[platform];

  test(`${platform}: a complete package passes`, (t) => {
    const { app } = completePackage(t, platform);
    const { status, output } = runGate(app, platform);
    assert.equal(status, 0, output);
  });

  test(`${platform}: a package with no GGUF reranker worker is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    remove(unpacked, GGUF_WORKER);
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /ggufRerankerWorker\.js/);
  });

  test(`${platform}: a package without one of the files the app opens is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    for (const rel of PACKED) {
      putAsar(unpacked, PACKED.filter((other) => other !== rel));
      const { status, output } = runGate(app, platform);
      assert.equal(status, 1, rel);
      assert.ok(output.includes(`Missing in app.asar: ${rel}`), output);
    }
    fs.writeFileSync(path.join(path.dirname(unpacked), 'app.asar'), 'cut off');
    assert.match(runGate(app, platform).output, /app\.asar is missing or cannot be read/);
    putAsar(unpacked, PACKED);
    for (const rel of ['dist-electron/electron/services/extensions/host/bootstrap.js', 'dist-electron/premium/electron/autoAnswer/decider/deciderWorker.js']) {
      remove(unpacked, rel);
      const { status, output } = runGate(app, platform);
      assert.equal(status, 1, rel);
      assert.match(output, new RegExp(path.posix.basename(rel).replace('.', '\\.')));
      put(unpacked, rel);
    }
  });

  test(`${platform}: a package without one of the libraries the app loads is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    for (const rel of LIBRARIES[platform]) {
      // Only this file: its folder and what else is in it stay (a folder on its own proves nothing).
      fs.rmSync(path.join(unpacked, ...rel.split('/')), { recursive: true, force: true });
      put(unpacked, `${path.posix.dirname(rel)}/another-file`);
      const { status, output } = runGate(app, platform);
      assert.equal(status, 1, `passed without ${rel}`);
      assert.ok(output.split('\\').join('/').includes(rel), `${rel} is not named:\n${output}`);
      put(unpacked, rel);
    }
    const { status, output } = runGate(app, platform);
    assert.equal(status, 0, output);
  });

  test(`${platform}: a package with no llama.cpp runtime is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    remove(unpacked, 'node_modules/@node-llama-cpp');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`@node-llama-cpp/${firstRuntime}`));
  });

  test(`${platform}: another operating system's runtime does not count`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    remove(unpacked, 'node_modules/@node-llama-cpp');
    for (const name of RUNTIMES[platform === 'darwin' ? 'win32' : 'darwin']) putRuntime(unpacked, name);
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`@node-llama-cpp/${firstRuntime}`));
  });

  test(`${platform}: a runtime folder without its binary is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    remove(unpacked, `node_modules/@node-llama-cpp/${firstRuntime}/bins/${firstRuntime}/llama-addon.node`);
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /llama-addon\.node/);
  });

  test(`${platform}: an empty runtime binary is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    put(unpacked, `node_modules/@node-llama-cpp/${firstRuntime}/bins/${firstRuntime}/llama-addon.node`, '');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /llama-addon\.node/);
  });

  for (const [label, body] of [['missing', null], ['unreadable', '{bad']]) {
    test(`${platform}: a runtime whose build metadata is ${label} is refused`, (t) => {
      // node-llama-cpp treats a folder without readable metadata as "no
      // prebuilt binary", and with build:'never' there is nothing to fall back to.
      const { app, unpacked } = completePackage(t, platform);
      if (body === null) remove(unpacked, runtimeMetadata(firstRuntime));
      else put(unpacked, runtimeMetadata(firstRuntime), body);
      const { status, output } = runGate(app, platform);
      assert.equal(status, 1, output);
      assert.match(output, /_nlcBuildMetadata\.json/);
    });
  }

  test(`${platform}: a runtime package with an unreadable manifest is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    put(unpacked, runtimeManifest(firstRuntime), '{bad');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`@node-llama-cpp/${firstRuntime}`));
  });

  test(`${platform}: an unreadable node-llama-cpp manifest is refused, not skipped`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    put(unpacked, 'node_modules/node-llama-cpp/package.json', '{bad');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /node-llama-cpp.*package\.json/);
  });

  test(`${platform}: an unreadable manifest deeper in the closure is refused, not skipped`, (t) => {
    // The old walk returned early here, so chalk's own missing dependency was
    // never looked for either.
    const { app, unpacked } = completePackage(t, platform);
    put(unpacked, 'node_modules/chalk/package.json', '{bad');
    remove(unpacked, 'node_modules/ansi-x');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /chalk.*package\.json/);
  });

  test(`${platform}: a manifest that is JSON but not an object is refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    put(unpacked, 'node_modules/chalk/package.json', 'null');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /chalk.*package\.json/);
  });

  test(`${platform}: a missing dependency of node-llama-cpp is still refused`, (t) => {
    const { app, unpacked } = completePackage(t, platform);
    remove(unpacked, 'node_modules/ansi-x');
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, /ansi-x \(needed by chalk\)/);
  });
}

for (const [arch, other] of [['x64', 'arm64'], ['arm64', 'x64']]) {
  test(`darwin ${arch}: the libraries of the other CPU do not count`, (t) => {
    // An Apple-Silicon build host has mac-arm64-metal from npm and never mac-x64:
    // without ensure-node-llama-cpp-mac-deps.js the Intel app has no runtime.
    const { app, unpacked } = completePackage(t, 'darwin', arch);
    const own = [...gate.REQUIRED_UNPACKED_NATIVE_DARWIN[arch], `node_modules/@node-llama-cpp/${arch === 'arm64' ? 'mac-arm64-metal' : 'mac-x64'}`];
    for (const rel of own) remove(unpacked, rel);
    for (const rel of gate.REQUIRED_UNPACKED_NATIVE_DARWIN[other]) put(unpacked, rel);
    putRuntime(unpacked, other === 'arm64' ? 'mac-arm64-metal' : 'mac-x64');
    const { status, output } = runGate(app, 'darwin');
    assert.equal(status, 1, output);
    for (const rel of own) assert.ok(output.includes(rel), `${rel}\n${output}`);
    assert.ok(own.some((rel) => rel.includes('canvas')) && own.some((rel) => rel.includes('native-module')));
  });
}

test('win32: a GPU-only runtime is refused, because a PC without that GPU has nothing to load', (t) => {
  const { app, unpacked } = completePackage(t, 'win32');
  remove(unpacked, 'node_modules/@node-llama-cpp/win-x64');
  putRuntime(unpacked, 'win-x64-vulkan');
  const { status, output } = runGate(app, 'win32');
  assert.equal(status, 1, output);
  assert.match(output, /@node-llama-cpp\/win-x64\b/);
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: a runtime of another version than node-llama-cpp is refused`, (t) => {
    // node-llama-cpp will not load it, so a complete runtime left over from
    // another version is the same as no runtime: every GGUF model fails.
    const { app, unpacked } = completePackage(t, platform);
    const [name] = RUNTIMES[platform];
    put(unpacked, runtimeManifest(name), JSON.stringify({ name: `@node-llama-cpp/${name}`, version: '3.19.0' }));
    const { status, output } = runGate(app, platform);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`@node-llama-cpp/${name} is version 3\\.19\\.0, but node-llama-cpp is 3\\.20\\.0`));
  });
}

test('the runtime check names an unsupported platform instead of guessing', () => {
  assert.equal(typeof gate.llamaRuntimeProblems, 'function', 'the gate should export llamaRuntimeProblems');
  assert.throws(() => gate.llamaRuntimeProblems(os.tmpdir(), 'linux'), /Unsupported platform: linux/);
});

test('the gate still runs when the checkout is reached through a link', (t) => {
  // Importable for these tests means "does nothing unless run directly". A
  // wrong answer to "was I run directly" would make the build gate print
  // nothing and exit 0, which is the one failure a gate may not have. Node
  // resolves the entry script's real path but leaves argv[1] as typed, so a
  // linked checkout is where the two disagree.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-package-gate-link-'));
  // The link reaches this whole checkout, so it is detached before the delete.
  t.after(() => removeTreeWithLinks(dir, ['checkout']));
  const link = path.join(dir, 'checkout');
  try {
    // 'junction' needs no privilege on Windows and is ignored elsewhere.
    fs.symlinkSync(path.resolve(__dirname, '..', '..'), link, 'junction');
  } catch (error) {
    t.skip(`cannot create a directory link here: ${error.code}`);
    return;
  }
  const result = spawnSync(
    process.execPath,
    [path.join(link, 'scripts', 'verify-packaged-local-assets.mjs')],
    { encoding: 'utf8' },
  );
  assert.match(result.stdout, /\[verify-packaged-local-assets\] source mode/, 'the gate must run, not exit silently');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test('source mode: this repository still unpacks everything the GGUF path needs', () => {
  // The repo-tree half of the gate, which `npm run app:build` runs before
  // packaging on both operating systems.
  for (const glob of ['**/ggufRerankerWorker.js', '**/node_modules/node-llama-cpp/**', '**/node_modules/@node-llama-cpp/**']) {
    assert.ok(gate.REQUIRED_ASARUNPACK_GLOBS?.includes(glob), `the gate should require the asarUnpack glob ${glob}`);
  }
  assert.ok(gate.REQUIRED_PACKAGE_DIRS.includes('node_modules/node-llama-cpp'));
  const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

// ── Parakeet Neural Engine helper (Apple Silicon packages only) ──────────────
// Only the arm64 package carries the helper.

/** A universal (fat) header listing the given slices. */
function putFatExecutable(app, cpuTypes) {
  const header = Buffer.alloc(8 + cpuTypes.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(cpuTypes.length, 4);
  cpuTypes.forEach((cpu, i) => header.writeUInt32BE(cpu, 8 + i * 20));
  put(path.join(app, 'Contents', 'MacOS'), 'X', header);
}

const ANE_HELPER = `Contents/Resources/parakeet-ane/${gate.PARAKEET_ANE_HELPER}`;

test('darwin arm64: a package without the Parakeet Neural Engine helper is refused', (t) => {
  const { app } = completePackage(t, 'darwin', 'arm64');
  const { status, output } = runGate(app, 'darwin');
  assert.equal(status, 1, output);
  assert.match(output, /Missing Parakeet Neural Engine helper/);
});

// The gate reads the execute bit with fs.accessSync(X_OK), which a Windows host
// cannot represent (every file passes), and macOS packages are only built and
// gated on macOS.
test('darwin arm64: a non-executable helper is refused, an executable one passes', { skip: process.platform === 'win32' && 'no execute bit on a Windows host' }, (t) => {
  const { app } = completePackage(t, 'darwin', 'arm64');
  const helper = put(app, ANE_HELPER);
  fs.chmodSync(helper, 0o644);
  let run = runGate(app, 'darwin');
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /Parakeet Neural Engine helper is not executable/);
  fs.chmodSync(helper, 0o755);
  run = runGate(app, 'darwin');
  assert.equal(run.status, 0, run.output);
});

test('darwin x64: the Intel package is not asked for the helper', (t) => {
  const { app } = completePackage(t, 'darwin');
  const { status, output } = runGate(app, 'darwin');
  assert.equal(status, 0, output);
});

test('darwin universal: an arm64 slice means the helper is required', (t) => {
  const { app } = completePackage(t, 'darwin', 'arm64');
  putFatExecutable(app, [CPU_TYPE_X86_64, CPU_TYPE_ARM64]);
  assert.equal(gate.macAppHasArm64(app), true);
  const { status, output } = runGate(app, 'darwin');
  assert.equal(status, 1, output);
  assert.match(output, /Missing Parakeet Neural Engine helper/);
});

test('Mach-O arch detection: x64-only is false, no executable is unknown', (t) => {
  const { app } = completePackage(t, 'darwin');
  fs.rmSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  assert.equal(gate.macAppHasArm64(app), null);
  const { status, output } = runGate(app, 'darwin');
  assert.equal(status, 1);
  assert.match(output, /Could not read which CPU this app is for/);
  putFatExecutable(app, [CPU_TYPE_X86_64]);
  assert.equal(gate.macAppHasArm64(app), false);
});

test('win32: never asked for the macOS helper', (t) => {
  const { app } = completePackage(t, 'win32');
  const { status, output } = runGate(app, 'win32');
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /Parakeet Neural Engine/);
});
