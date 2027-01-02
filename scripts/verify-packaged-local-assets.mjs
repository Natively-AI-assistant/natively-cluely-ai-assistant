#!/usr/bin/env node
// Fail-loud validation that Natively's REQUIRED packaged assets are present so a
// clean machine with no Ollama, no API keys, no internet, and no dev repo can:
//   - launch the app
//   - run local diagnostics
//   - use the packaged local fallback stack (intent + embedding)
//   - run a GGUF model the user downloads (worker + llama.cpp runtime + the
//     runtime's own imports, all resolvable from app.asar.unpacked)
//
// Runs in two modes:
//
//   node scripts/verify-packaged-local-assets.mjs                       (source mode)
//     verifies the repo tree before packaging.
//
//   node scripts/verify-packaged-local-assets.mjs --app <path-to-.app|unpacked> [--platform darwin|win32]
//     verifies the GENERATED package contents. Platform is auto-detected from
//     the artifact's own directory layout (Contents/Resources vs resources/);
//     --platform is only needed for an already-unpacked --dir output that has
//     neither wrapper, since detection has nothing to look at in that case.
//
// Exit code 1 on any missing required asset — including the bundled reranker:
// REQUIRED_MODEL_FILES below lists all four of its files, so a package missing
// the reranker FAILS this gate. (Stale-comment fix 2026-08-13: this header
// previously claimed the reranker was "OPTIONAL … intentionally NOT checked
// here", contradicting the list 20 lines down; the reranker download provider
// lazy-download path exists only as a dev/self-heal fallback.)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isEntryScript } from './lib/is-entry-script.mjs';
import disguiseNames from './disguise-name.cjs';
import runtimeFiles from './lib/runtime-files.cjs';
import installedPatches from './lib/installed-patches.cjs';
import packedDependencies from './lib/packed-dependencies.cjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Apple Speech helper binary name — derived from the disguise alias so it stays
// in lockstep with scripts/build-apple-speech.js HELPER_NAME (never the brand).
const APPLE_SPEECH_HELPER = `${disguiseNames.darwin}-asr`;
// Parakeet Neural Engine helper — same derivation as scripts/build-parakeet-ane.js
// HELPER_NAME. Apple Silicon packages only: the Intel package never has one.
const PARAKEET_ANE_HELPER = `${disguiseNames.darwin}-parakeet`;

// Required packaged model files (the source of truth for the local fallback stack).
const REQUIRED_MODEL_FILES = [
  // The bundled cross-encoder. ms-marco replaced bge-reranker-base on
  // 2026-09-04: bge measured WORSE than no reranker at all (MRR 0.7558 against
  // a 0.8368 baseline) while costing 283MB, where ms-marco is +0.0320 at 24MB
  // and 211ms. docs/reranker-benchmark-2026-09-04.md
  'Xenova/ms-marco-MiniLM-L-6-v2/config.json',
  'Xenova/ms-marco-MiniLM-L-6-v2/tokenizer.json',
  'Xenova/ms-marco-MiniLM-L-6-v2/tokenizer_config.json',
  'Xenova/ms-marco-MiniLM-L-6-v2/onnx/model_quantized.onnx',

  // multilingual-e5-small — the default bundled embedder since 2026-09-22
  // (electron/rag/bundledLocalEmbedding.ts). A release must never ship without it.
  'Xenova/multilingual-e5-small/manifest.json',
  'Xenova/multilingual-e5-small/config.json',
  'Xenova/multilingual-e5-small/tokenizer.json',
  'Xenova/multilingual-e5-small/tokenizer_config.json',
  'Xenova/multilingual-e5-small/special_tokens_map.json',
  'Xenova/multilingual-e5-small/onnx/model_quantized.onnx',
];

// Required dependency directories in node_modules.
const REQUIRED_PACKAGE_DIRS = [
  'node_modules/@huggingface/transformers',
  'node_modules/onnxruntime-common',
  'node_modules/onnxruntime-node',
  // GGUF rerankers and embedders (ggufRerankerWorker, localEmbeddingWorker).
  'node_modules/node-llama-cpp',
];

// Required asarUnpack globs (kept as a single source of truth for the
// package.json#build.asarUnpack list).
const REQUIRED_ASARUNPACK_GLOBS = [
  '**/node_modules/@huggingface/transformers/**',
  '**/node_modules/onnxruntime-common/**',
  '**/node_modules/onnxruntime-node/**',
  '**/localEmbeddingWorker.js',
  '**/localRerankerWorker.js',
  '**/whisperWorker.js',
  // 2026-09-05: the interaction router's ONNX worker. RouterModel rewrites
  // app.asar to app.asar.unpacked when it resolves this path, and without the
  // glob that rewrite points at a file that was never unpacked. It fails only
  // in a packaged build, and only when the flag is on.
  '**/routerWorker.js',
  // 2026-10-09: the GGUF path. All three were already in package.json; none
  // was required HERE, so deleting one passed this gate. node-llama-cpp's own
  // dependencies are not listed one by one: the packaged-mode closure walk
  // below and NodeLlamaCppDepsAreUnpacked2026_10_07.test.mjs derive them.
  '**/ggufRerankerWorker.js',
  '**/node_modules/node-llama-cpp/**',
  '**/node_modules/@node-llama-cpp/**',
  '**/node_modules/better-sqlite3/**',
  '**/node_modules/keytar/**',
  '**/node_modules/sqlite-vec/**',
  '**/node_modules/sqlite-vec-*/**',
  '**/node_modules/sharp/**',
  // 2026-08-02: sharp's TRANSITIVE runtime deps must be unpacked too. sharp
  // was unpacked but detect-libc/semver/@img/colour were not, and Node
  // resolution from the unpacked PHYSICAL path never re-enters app.asar —
  // workers loading sharp via @huggingface/transformers died with
  // "Cannot find module 'detect-libc'" (ModelPreloader + LocalEmbeddingProvider
  // degraded in the shipped 2.8.5). The scope-wide @img glob replaces the
  // narrower '@img/sharp*' one so @img/colour is covered as well; the
  // closure-based guard in OnnxWorkerIsolationHardening2026_07_05.test.mjs
  // recomputes sharp's real dependency tree so future dep drift is caught.
  '**/node_modules/detect-libc/**',
  '**/node_modules/semver/**',
  '**/node_modules/@img/**',
];

// Built scripts the app starts as a worker or a utility process (checked after
// build:electron has run; in a package, under app.asar.unpacked).
const REQUIRED_WORKER_FILES = runtimeFiles.UNPACKED_SCRIPTS;

// Must be inside app.asar. build.files names each built file (2026-12-24), and
// electron-builder says nothing about a pattern that matches no file.
const REQUIRED_PACKED_FILES = ['package.json', 'dist/index.html', ...runtimeFiles.PACKED_FILES];

// Required native binaries for the packaged app (the asarUnpack globs must place
// them under app.asar.unpacked). Checked in packaged mode only.
//
// Split per platform (2026-09-09): this list was macOS-only despite the script
// itself already being able to verify a Windows artifact (resolveResourcesDir
// below has handled the Windows resources/ layout all along) — a Windows
// packaged build had no check that sqlite-vec-windows-x64, keytar, or the Rust
// native-module actually landed under app.asar.unpacked, even though
// package.json lists sqlite-vec-windows-x64 as a real shipped
// optionalDependency. Entries shared by both platforms (better-sqlite3,
// keytar) use an identical relative path on every OS, so they live in COMMON.
// onnxruntime-node/bin is checked per-platform sub-directory
// (bin/napi-v6/<platform>), not the bare bin/ dir — a bare-directory check
// would pass even if the OTHER platform's binaries were the only ones
// unpacked.
const REQUIRED_UNPACKED_NATIVE_COMMON = [
  'node_modules/better-sqlite3/build/Release/better_sqlite3.node',
  'node_modules/keytar/build/Release/keytar.node',
];
// One .app per CPU, each with the libraries of its own (build.files leaves the
// other CPU's out, 2026-12-25).
const REQUIRED_UNPACKED_NATIVE_DARWIN = Object.fromEntries(['arm64', 'x64'].map((arch) => [arch, [
  `node_modules/onnxruntime-node/bin/napi-v6/darwin/${arch}/onnxruntime_binding.node`,
  // The Auto Answer decider's own onnxruntime 1.24.3 (npm alias; deciderRuntime.ts).
  // Apple Silicon only: 1.24 ships no Intel Mac build, and Intel Macs run the
  // 4-bit graph on the app runtime above.
  ...(arch === 'arm64' ? ['node_modules/onnxruntime-node-decider/bin/napi-v6/darwin/arm64/onnxruntime_binding.node'] : []),
  `node_modules/@img/sharp-darwin-${arch}/lib`,
  `node_modules/@img/sharp-libvips-darwin-${arch}/lib`,
  `node_modules/@napi-rs/canvas-darwin-${arch}/skia.darwin-${arch}.node`,
  `node_modules/sqlite-vec-darwin-${arch}/vec0.dylib`,
  `native-module/index.darwin-${arch}.node`,
]]));
// Windows entries are UNVERIFIED against a real packaged artifact — this repo
// has no Windows machine to build and check one from. They are derived from
// each dependency's own published package layout (sharp 0.34.5's package.json
// lists @img/sharp-win32-{arch} but NO @img/sharp-libvips-win32-{arch} — unlike
// darwin, the win32 package carries libvips-42.dll in its own lib/, so a
// separate libvips entry here named a directory no Windows build contains;
// sqlite-vec-windows-x64 ships vec0.dll at its package root, confirmed
// locally; the Rust native-module's win32 binary name comes from
// native-module/index.js's own require() fallback chain, msvc-first).
// Requires physical Windows verification before this list can be trusted the
// way the DARWIN one is.
const REQUIRED_UNPACKED_NATIVE_WIN32 = [
  // The files, not their folder: build.files picks the onnxruntime folder by the
  // building computer's system (${platform}), so a Windows app packed on a Mac
  // has none of these, and the four DLLs below would still make the folder.
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',
  // Whisper runs on the graphics card through it.
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/DirectML.dll',
  'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
  'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node',
  'node_modules/sqlite-vec-windows-x64/vec0.dll',
  // The Visual C++ runtime onnxruntime-node's binaries import. Not part of any
  // npm package: scripts/bundle-vc-runtime.cjs copies them in during afterPack.
  // Without them every local model fails to load on a PC that has never had
  // the Visual C++ Redistributable installed.
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/msvcp140.dll',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/msvcp140_1.dll',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/vcruntime140.dll',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/vcruntime140_1.dll',
  // The decider's onnxruntime 1.24.3 (utility process), with the same four.
  'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/onnxruntime_binding.node',
  'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/onnxruntime.dll',
  'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/msvcp140.dll',
  'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/msvcp140_1.dll',
  'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/vcruntime140.dll',
  'node_modules/onnxruntime-node-decider/bin/napi-v6/win32/x64/vcruntime140_1.dll',
  // The same four beside node-llama-cpp's CPU runtime, the one every PC falls
  // back to: its addon and DLLs import them too, and are tested in a child
  // process where onnxruntime's copies are not loaded. The package ships three;
  // bundle-vc-runtime.cjs (llamaRuntimeBinDirs) adds what it lacks.
  'node_modules/@node-llama-cpp/win-x64/bins/win-x64/msvcp140.dll',
  'node_modules/@node-llama-cpp/win-x64/bins/win-x64/msvcp140_1.dll',
  'node_modules/@node-llama-cpp/win-x64/bins/win-x64/vcruntime140.dll',
  'node_modules/@node-llama-cpp/win-x64/bins/win-x64/vcruntime140_1.dll',
];
// native-module ships one of two ABI variants per arch (index.js tries msvc
// first, falls back to gnu) — checked with checkAny, not checkFile.
const REQUIRED_UNPACKED_NATIVE_WIN32_ANY = [
  ['native-module/index.win32-x64-msvc.node', 'native-module/index.win32-x64-gnu.node'],
];

// llama.cpp runtimes that must be in the package, by @node-llama-cpp/<name>.
//
// The workers call getLlama({ build: 'never' }): nothing is compiled on a
// customer's machine, so a package without a prebuilt runtime for its target
// cannot run any GGUF model. node-llama-cpp picks the package by OS and CPU
// (getPrebuiltBinariesPackageDirectoryForBuildOptions) and loads
// bins/<name>/llama-addon.node from it.
//
// darwin: the one of the app's own CPU. npm installs only mac-arm64-metal on an
// Apple-Silicon host (mac-x64 declares cpu: x64), so
// scripts/ensure-node-llama-cpp-mac-deps.js fetches the other for the Intel app.
//
// win32: the CPU build, the only one a package holds: build.files leaves
// win-x64-vulkan and win-x64-cuda out, which the packaged app never loads
// (electron/rag/llamaCppOptions.ts says why).
//
// Layout taken from the published 3.20.0 packages and, for mac-arm64-metal,
// the installed one. Windows: UNVERIFIED against a real packaged artifact from
// this machine; build-smoke.yml runs this gate on windows-latest.
const REQUIRED_LLAMA_RUNTIMES = {
  'darwin-arm64': ['mac-arm64-metal'],
  'darwin-x64': ['mac-x64'],
  'win32-x64': ['win-x64'],
};

const errors = [];
const notes = [];

function exists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

function checkFile(root, rel, label) {
  const full = path.join(root, rel);
  if (!exists(full)) {
    errors.push(`Missing ${label}: ${full}`);
    return;
  }
  let size = 0;
  try { size = fs.statSync(full).size; } catch {}
  if (size === 0) errors.push(`Empty ${label} (0 bytes): ${full}`);
}

function checkAny(root, relCandidates, label) {
  let found = false;
  for (const rel of relCandidates) {
    if (exists(path.join(root, rel))) { found = true; break; }
  }
  if (!found) errors.push(`Missing ${label}: tried ${relCandidates.map((r) => path.join(root, r)).join(', ')}`);
}

/**
 * Every package `rootName` needs, resolved the way Node's ESM loader does it:
 * on the real filesystem, nearest node_modules first, never into app.asar.
 *
 * node-llama-cpp is unpacked (it ships native binaries) and ESM, so its imports
 * resolve from app.asar.unpacked/. A dependency that electron-builder hoisted
 * into app.asar is invisible there and the GGUF reranker dies with
 * "Cannot find package 'chalk'" (see build.asarUnpack in package.json and
 * electron/rag/__tests__/NodeLlamaCppDepsAreUnpacked2026_10_07.test.mjs).
 * Optional dependencies are per-OS/arch and may legitimately be absent.
 *
 * A package.json that cannot be read as a JSON object is reported, never
 * skipped: Node refuses to import from such a package, and skipping it also
 * hid everything that package depends on.
 *
 * @returns {{ unresolved: string[], unreadable: string[] }}
 */
function unpackedImportClosureMisses(unpackedRoot, rootName) {
  const lookup = (fromDir, name) => {
    let dir = fromDir;
    for (;;) {
      const candidate = path.join(dir, 'node_modules', name);
      if (exists(path.join(candidate, 'package.json'))) return candidate;
      if (path.resolve(dir) === path.resolve(unpackedRoot)) return null;
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  };
  const rootDir = lookup(unpackedRoot, rootName);
  if (!rootDir) return { unresolved: [rootName], unreadable: [] };

  const missing = new Set();
  const unreadable = new Set();
  const seen = new Set();
  const walk = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const manifest = readJsonObject(path.join(dir, 'package.json'));
    if (!manifest) {
      unreadable.add(path.relative(unpackedRoot, path.join(dir, 'package.json')).split(path.sep).join('/'));
      return;
    }
    for (const name of Object.keys(manifest.dependencies || {})) {
      const found = lookup(dir, name);
      if (found) walk(found); else missing.add(`${name} (needed by ${manifest.name})`);
    }
    for (const name of Object.keys(manifest.optionalDependencies || {})) {
      const found = lookup(dir, name);
      if (found) walk(found);
    }
  };
  walk(rootDir);
  return { unresolved: [...missing].sort(), unreadable: [...unreadable].sort() };
}

/** A file's contents as a JSON object, or null if it is missing or anything else. */
function readJsonObject(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * What stops node-llama-cpp loading a prebuilt runtime for `platform` from this
 * unpacked tree. Empty when every required runtime is loadable as far as files
 * can show: a real manifest of node-llama-cpp's own version, the entry
 * node-llama-cpp imports to find the folder, a non-empty binary, and the build
 * metadata it refuses to load without.
 *
 * It does not open the binary. A wrong-architecture or damaged addon still
 * needs the app to be launched on that machine.
 */
function llamaRuntimeProblems(unpackedRoot, platform, arch = 'x64') {
  const names = REQUIRED_LLAMA_RUNTIMES[`${platform}-${arch}`];
  if (!names) throw new Error(`Unsupported platform: ${platform}`);

  // node-llama-cpp refuses a runtime package whose version is not its own
  // (compileLLamaCpp.js: getPrebuiltBinaryPath returns null on a mismatch), so
  // a complete runtime of another version is the same as none.
  const coreVersion = readJsonObject(path.join(unpackedRoot, 'node_modules', 'node-llama-cpp', 'package.json'))?.version;

  const problems = [];
  for (const name of names) {
    const pkg = `node_modules/@node-llama-cpp/${name}`;
    const at = (rel) => path.join(unpackedRoot, ...pkg.split('/'), ...rel.split('/'));
    const nonEmpty = (rel) => {
      try { return fs.statSync(at(rel)).size > 0; } catch { return false; }
    };
    if (!exists(at('package.json'))) {
      problems.push(`${pkg} is not in the package`);
      continue;
    }
    const manifest = readJsonObject(at('package.json'));
    if (!manifest) {
      problems.push(`${pkg}/package.json is not a readable manifest`);
    } else if (typeof coreVersion === 'string' && manifest.version !== coreVersion) {
      problems.push(`${pkg} is version ${manifest.version}, but node-llama-cpp is ${coreVersion} and only loads a runtime of its own version`);
    }
    for (const rel of ['dist/index.js', `bins/${name}/llama-addon.node`]) {
      if (!nonEmpty(rel)) problems.push(`${pkg}/${rel} is missing or empty`);
    }
    const metadata = `bins/${name}/_nlcBuildMetadata.json`;
    if (!readJsonObject(at(metadata))) problems.push(`${pkg}/${metadata} is missing or unreadable`);
  }
  return problems;
}

function verifySource() {
  console.log('[verify-packaged-local-assets] source mode');
  const modelsRoot = path.join(repoRoot, 'resources', 'models');
  for (const rel of REQUIRED_MODEL_FILES) checkFile(modelsRoot, rel, 'required model file');
  for (const dir of REQUIRED_PACKAGE_DIRS) {
    if (!exists(path.join(repoRoot, dir))) errors.push(`Missing required dependency dir: ${dir} (run npm ci)`);
  }

  // Assert the asarUnpack/extraResources config still lists what runtime needs.
  for (const { patch, file } of installedPatches.missingPatches(repoRoot)) {
    errors.push(`patches/${patch} is not installed in ${file} (run npm install)`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const asarUnpack = pkg?.build?.asarUnpack || [];
  for (const glob of REQUIRED_ASARUNPACK_GLOBS) {
    if (!asarUnpack.includes(glob)) errors.push(`package.json build.asarUnpack is missing required glob: ${glob}`);
  }
  const extraResources = pkg?.build?.extraResources || [];
  const hasModels = extraResources.some((e) => (typeof e === 'object' ? e.from : e) === 'resources/models/');
  if (!hasModels) errors.push('package.json build.extraResources must copy resources/models/ → models/');

  // Worker files exist only after build:electron; warn (not fail) if not built yet.
  for (const rel of REQUIRED_WORKER_FILES) {
    if (!exists(path.join(repoRoot, rel))) notes.push(`worker not built yet (run build:electron): ${rel}`);
  }
}

function resolveResourcesDir(appArg) {
  const abs = path.resolve(appArg);
  const macResources = path.join(abs, 'Contents', 'Resources');
  if (exists(macResources)) return { resources: macResources, platform: 'darwin' };
  const winResources = path.join(abs, 'resources');
  if (exists(winResources)) return { resources: winResources, platform: 'win32' };
  if (exists(path.join(abs, 'app.asar.unpacked')) || exists(path.join(abs, 'models'))) {
    return { resources: abs, platform: null };
  }
  return { resources: macResources, platform: 'darwin' };
}

const MH_MAGIC_64 = 0xfeedfacf; // thin 64-bit Mach-O, read little-endian
const FAT_MAGIC = 0xcafebabe; // universal binary, big-endian header
const CPU_TYPE_ARM64 = 0x0100000c;

/**
 * Whether a .app's main executable has an arm64 slice, from its Mach-O header.
 * null when there is no readable executable (an unpacked fixture), so callers
 * can tell "Intel package" from "cannot tell".
 */
function macAppHasArm64(appDir) {
  const macosDir = path.join(appDir, 'Contents', 'MacOS');
  let entries;
  try { entries = fs.readdirSync(macosDir); } catch { return null; }
  let sawMachO = false;
  for (const name of entries) {
    let header;
    try {
      const fd = fs.openSync(path.join(macosDir, name), 'r');
      try {
        header = Buffer.alloc(4096);
        header = header.subarray(0, fs.readSync(fd, header, 0, header.length, 0));
      } finally { fs.closeSync(fd); }
    } catch { continue; }
    if (header.length < 8) continue;
    if (header.readUInt32LE(0) === MH_MAGIC_64) {
      sawMachO = true;
      if (header.readUInt32LE(4) === CPU_TYPE_ARM64) return true;
    } else if (header.readUInt32BE(0) === FAT_MAGIC) {
      sawMachO = true;
      const count = header.readUInt32BE(4);
      for (let i = 0; i < count && 8 + i * 20 + 4 <= header.length; i += 1) {
        if (header.readUInt32BE(8 + i * 20) === CPU_TYPE_ARM64) return true;
      }
    }
  }
  return sawMachO ? false : null;
}

/** Looks a path up in an app.asar's file list (its header). null when there is no readable one. */
function asarEntry(file) {
  let header;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      const json = Buffer.alloc(head.readUInt32LE(12));
      fs.readSync(fd, json, 0, json.length, 16);
      header = JSON.parse(json.toString('utf8'));
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  return (rel) => rel.split('/').reduce((node, part) => node?.files?.[part], header);
}

function verifyPackaged(appArg, platformArg) {
  console.log('[verify-packaged-local-assets] packaged mode:', appArg);
  const { resources, platform: detectedPlatform } = resolveResourcesDir(appArg);
  if (!exists(resources)) {
    errors.push(`Could not locate Resources dir under: ${appArg}`);
    return;
  }
  // --platform overrides detection for a layout resolveResourcesDir can't tell
  // apart on its own (an already-unpacked --dir output with no Contents/ or
  // resources/ wrapper); detection wins when it found one, since the actual
  // directory structure is stronger evidence than a caller-supplied guess.
  const platform = detectedPlatform || platformArg;
  if (platform !== 'darwin' && platform !== 'win32') {
    errors.push(
      `Could not determine target platform for ${appArg} — pass --platform darwin|win32 explicitly.`,
    );
    return;
  }
  let arch = 'x64';
  if (platform === 'darwin') {
    const hasArm64 = macAppHasArm64(path.resolve(appArg));
    if (hasArm64 === null) {
      errors.push(`Could not read which CPU this app is for: no executable in ${path.join(appArg, 'Contents', 'MacOS')}`);
      return;
    }
    if (hasArm64) arch = 'arm64';
  }
  console.log('[verify-packaged-local-assets] target platform:', platform, arch);

  const modelsRoot = path.join(resources, 'models');
  for (const rel of REQUIRED_MODEL_FILES) checkFile(modelsRoot, rel, 'packaged model file');

  const unpacked = path.join(resources, 'app.asar.unpacked');
  for (const dir of REQUIRED_PACKAGE_DIRS) {
    if (!exists(path.join(unpacked, dir))) errors.push(`Missing unpacked dependency: app.asar.unpacked/${dir}`);
  }

  // The unpacked package being present is not enough: its own imports must
  // resolve from there too. Checked by name against the real unpacked tree.
  const closure = unpackedImportClosureMisses(unpacked, 'node-llama-cpp');
  for (const miss of closure.unresolved) {
    errors.push(
      `node-llama-cpp cannot resolve ${miss} from app.asar.unpacked ` +
      '(add "**/node_modules/<name>/**" to build.asarUnpack in package.json).',
    );
  }
  for (const manifest of closure.unreadable) {
    errors.push(
      `node-llama-cpp imports through app.asar.unpacked/${manifest}, which is not a readable manifest ` +
      '(the package was packed incompletely; its own dependencies could not be checked).',
    );
  }

  // The runtime itself. Without one for this target every GGUF model fails to
  // load, and nothing above notices: the packages are optional dependencies.
  for (const problem of llamaRuntimeProblems(unpacked, platform, arch)) {
    errors.push(
      `GGUF runtime for ${platform}: app.asar.unpacked/${problem}` +
      (platform === 'darwin' ? ' (run scripts/ensure-node-llama-cpp-mac-deps.js before packaging).' : '.'),
    );
  }

  // Native binaries & modules that must be present in the packaged app.
  const platformNative = platform === 'darwin' ? REQUIRED_UNPACKED_NATIVE_DARWIN[arch] : REQUIRED_UNPACKED_NATIVE_WIN32;
  for (const rel of [...REQUIRED_UNPACKED_NATIVE_COMMON, ...platformNative]) {
    checkAny(unpacked, [rel], `unpacked native asset ${rel}`);
  }
  if (platform === 'win32') {
    for (const candidates of REQUIRED_UNPACKED_NATIVE_WIN32_ANY) {
      checkAny(unpacked, candidates, `unpacked native asset (one of ${candidates.join(' | ')})`);
    }
  }

  for (const rel of REQUIRED_WORKER_FILES) {
    const full = path.join(unpacked, rel);
    if (!exists(full)) errors.push(`Missing unpacked worker: app.asar.unpacked/${rel}`);
  }

  const packed = asarEntry(path.join(resources, 'app.asar'));
  if (!packed) errors.push('app.asar is missing or cannot be read.');
  else {
    for (const rel of REQUIRED_PACKED_FILES) if (!packed(rel)) errors.push(`Missing in app.asar: ${rel}`);
    const missing = packedDependencies.missingPackedDependencies(path.join(resources, 'app.asar'));
    for (const miss of missing) errors.push(`Library missing in app.asar: ${miss}`);
    if (missing.length > 0) errors.push(packedDependencies.HOW_TO_FIX);
  }

  // Apple Speech helper (macOS only). Unlike every other asset above it is not
  // copied by electron-builder's `files`/`extraResources` — scripts/after-pack.cjs
  // compiles it straight into Contents/Resources/apple-speech/ per target arch.
  // That made it the one packaged asset with no verification gate: if the hook
  // is ever unwired, the app still builds and ships, and the failure surfaces
  // only at runtime as a spawn ENOENT the moment a user picks Apple Speech.
  if (platform === 'darwin') {
    const helper = path.join(resources, 'apple-speech', APPLE_SPEECH_HELPER);
    if (!exists(helper)) {
      errors.push(
        `Missing Apple Speech helper: Resources/apple-speech/${APPLE_SPEECH_HELPER} ` +
        '(scripts/after-pack.cjs should have compiled it during afterPack).',
      );
    } else {
      try {
        fs.accessSync(helper, fs.constants.X_OK);
      } catch {
        errors.push(`Apple Speech helper is not executable: Resources/apple-speech/${APPLE_SPEECH_HELPER}`);
      }
    }
  }

  // Parakeet Neural Engine helper (Apple Silicon packages only), compiled into
  // Contents/Resources/parakeet-ane/ by the same afterPack hook. Without it the
  // app still works — Parakeet falls back to the ONNX CPU engine — so a missing
  // helper is exactly the silent regression this gate exists to catch.
  if (platform === 'darwin' && arch === 'arm64') {
    const helper = path.join(resources, 'parakeet-ane', PARAKEET_ANE_HELPER);
    if (!exists(helper)) {
      errors.push(
        `Missing Parakeet Neural Engine helper: Resources/parakeet-ane/${PARAKEET_ANE_HELPER} ` +
        '(scripts/after-pack.cjs should have compiled it during afterPack).',
      );
    } else {
      try {
        fs.accessSync(helper, fs.constants.X_OK);
      } catch {
        errors.push(`Parakeet Neural Engine helper is not executable: Resources/parakeet-ane/${PARAKEET_ANE_HELPER}`);
      }
    }
  }
}

// Exported for scripts/__tests__/verify-packaged-local-assets.test.mjs, which
// builds a complete fake package from these lists and then removes one thing at
// a time. The CLI below is the only caller at build time.
export {
  REQUIRED_MODEL_FILES,
  REQUIRED_PACKAGE_DIRS,
  REQUIRED_ASARUNPACK_GLOBS,
  REQUIRED_WORKER_FILES,
  REQUIRED_PACKED_FILES,
  REQUIRED_LLAMA_RUNTIMES,
  REQUIRED_UNPACKED_NATIVE_COMMON,
  REQUIRED_UNPACKED_NATIVE_DARWIN,
  REQUIRED_UNPACKED_NATIVE_WIN32,
  REQUIRED_UNPACKED_NATIVE_WIN32_ANY,
  APPLE_SPEECH_HELPER,
  PARAKEET_ANE_HELPER,
  macAppHasArm64,
  unpackedImportClosureMisses,
  llamaRuntimeProblems,
};

// A build gate that wrongly decides it was imported prints nothing and exits 0,
// which is the one failure it may not have (lib/is-entry-script.mjs).
if (isEntryScript(import.meta.url)) {
  const appIdx = process.argv.indexOf('--app');
  const platformIdx = process.argv.indexOf('--platform');
  const platformArg = platformIdx !== -1 ? process.argv[platformIdx + 1] : undefined;
  if (appIdx !== -1 && process.argv[appIdx + 1]) {
    verifyPackaged(process.argv[appIdx + 1], platformArg);
  } else {
    verifySource();
  }

  for (const note of notes) console.warn('[verify-packaged-local-assets] NOTE:', note);

  if (errors.length > 0) {
    console.error('\n[verify-packaged-local-assets] FAILED — required packaged assets missing:');
    for (const e of errors) console.error('  ✗', e);
    process.exit(1);
  }

  console.log('[verify-packaged-local-assets] OK — all required packaged assets present.');
}
