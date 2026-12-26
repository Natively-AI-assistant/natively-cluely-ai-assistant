// What build.files lets into the app, checked with electron-builder's own matcher.
//
// THE FINDING (3.3.3, 2026-12-24): app.asar was 936 MB. 751 MB of it was
// dist-electron: every electron/**/*.ts is an esbuild entry for the tests, each
// bundled with all it imports, and `"dist-electron"` in build.files shipped them
// all. The rest was libraries of the other CPU and of Linux, the browser build of
// ONNX Runtime, a llama.cpp git bundle, SQLite's C source, and packages that are
// bundled into main.js already: nothing the app loads. That every package it can
// load does ship is checked in electron/utils/__tests__/PackagedRuntimeFiles2026_12_24.test.mjs.
//
// These rules only ever REMOVE from node_modules. A positive pattern containing
// `node_modules/` makes electron-builder insert `!**/node_modules/**` in front of
// it (getMainFileMatchers), which would drop every other dependency.
//
// And there is ONE list. electron-builder turns build.files into an object before
// it packs, so a list under `mac` or `win` is not added to it but stands beside it,
// and a list of exclusions alone means "everything else": such a package held the
// whole project folder (src, benchmarks, logs). The names of the other systems and
// CPUs are written with electron-builder's macros instead.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';
import { PLATFORMS, shipper } from './packageFilter.mjs';

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const build = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).build;
const { UNPACKED_SCRIPTS, PACKED_FILES, OPTIONAL_GLOBS } = require('../lib/runtime-files.cjs');

const TARGETS = [['darwin', 'arm64'], ['darwin', 'x64'], ['win32', 'x64']];

/** The native libraries a package needs, by system and CPU. */
const libraries = (platform, arch) => [
  `node_modules/onnxruntime-node/bin/napi-v6/${platform}/${arch}/onnxruntime_binding.node`,
  ...(platform === 'darwin' ? [
    `node_modules/@img/sharp-darwin-${arch}/lib/sharp-darwin-${arch}.node`,
    `node_modules/@img/sharp-libvips-darwin-${arch}/lib/libvips-cpp.dylib`,
    `node_modules/@napi-rs/canvas-darwin-${arch}/skia.darwin-${arch}.node`,
    `node_modules/sqlite-vec-darwin-${arch}/vec0.dylib`,
    `node_modules/@node-llama-cpp/${arch === 'arm64' ? 'mac-arm64-metal' : 'mac-x64'}/bins/x/llama-addon.node`,
    `native-module/index.darwin-${arch}.node`,
  ] : [
    'node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-0.35.5.node',
    'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
    'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node',
    'node_modules/sqlite-vec-windows-x64/vec0.dll',
    'node_modules/@node-llama-cpp/win-x64/bins/win-x64/llama-addon.node',
    'native-module/index.win32-x64-msvc.node',
  ]),
  // 1.24 has no Intel Mac build.
  ...(platform === 'darwin' && arch === 'x64' ? [] : [`node_modules/onnxruntime-node-decider/bin/napi-v6/${platform}/${arch}/onnxruntime_binding.node`]),
];

test('build.files lists exactly the built files the app opens', () => {
  const listed = build.files.filter((f) => f.startsWith('dist-electron'));
  assert.deepEqual([...listed].sort(), [...PACKED_FILES, ...OPTIONAL_GLOBS, ...UNPACKED_SCRIPTS].sort());
});

for (const [platform, arch] of TARGETS) {
  const ships = shipper(platform, arch);

  test(`${platform} ${arch}: every runtime file ships, and the test-only bundles do not`, () => {
    for (const rel of [...PACKED_FILES, ...UNPACKED_SCRIPTS, `dist-electron/electron/main.${platform}-${arch}.v8cache`]) {
      assert.equal(ships(rel), true, `${rel} must ship`);
    }
    for (const rel of [
      'dist-electron/electron/ipcHandlers.js',
      'dist-electron/electron/WindowHelper.js',
      'dist-electron/electron/llm/index.js',
      'dist-electron/electron/main.js.map',
      `dist-electron/electron/main.${platform}-${arch === 'x64' ? 'arm64' : 'x64'}.v8cache`,
      'dist-electron/premium/electron/autoAnswer/index.js',
    ]) assert.equal(ships(rel), false, `${rel} repeats main.js and must not ship`);
    for (const rel of ['dist/index.html', 'dist/assets/App-1.js', 'package.json']) {
      assert.equal(ships(rel), true, `${rel} must ship`);
    }
    for (const rel of ['src/App.tsx', 'electron/main.ts', 'scripts/build-electron.js', 'logs/telemetry.jsonl', 'benchmarks/a.json', '.env', 'README.md']) {
      assert.equal(ships(rel), false, `${rel} is the project's own and must not ship`);
    }
  });

  test(`${platform} ${arch}: what the app loads from node_modules still ships`, () => {
    for (const rel of [
      'node_modules/@huggingface/transformers/package.json',
      'node_modules/@huggingface/transformers/dist/transformers.node.mjs',
      'node_modules/@huggingface/transformers/dist/transformers.node.cjs',
      'node_modules/onnxruntime-common/dist/cjs/index.js',
      'node_modules/onnxruntime-node/dist/index.js',
      'node_modules/node-llama-cpp/dist/index.js',
      'node_modules/node-llama-cpp/llama/binariesGithubRelease.json',
      'node_modules/better-sqlite3/lib/index.js',
      'node_modules/better-sqlite3/build/Release/better_sqlite3.node',
      'node_modules/keytar/build/Release/keytar.node',
      'node_modules/js-tiktoken/dist/index.cjs',
      'node_modules/pdfjs-dist/legacy/build/pdf.mjs',
      'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      'node_modules/pdfjs-dist/standard_fonts/FoxitSans.pfb',
      'node_modules/pdf-parse/dist/pdf-parse/cjs/index.cjs',
      'node_modules/pdf-parse/dist/pdf-parse/cjs/pdf.worker.mjs',
      'node_modules/@google-cloud/speech/build/src/index.js',
    ]) assert.equal(ships(rel), true, `${rel} must ship`);
  });

  test(`${platform} ${arch}: the libraries of this system and CPU, and no others`, () => {
    const own = libraries(platform, arch);
    for (const rel of own) assert.equal(ships(rel), true, `${rel} must ship`);
    const others = platform === 'darwin' ? libraries('darwin', arch === 'arm64' ? 'x64' : 'arm64') : [];
    for (const os of Object.keys(PLATFORMS)) for (const cpu of ['x64', 'arm64']) for (const name of ['onnxruntime-node', 'onnxruntime-node-decider']) {
      if (`${name} ${os} ${cpu}` !== 'onnxruntime-node-decider darwin x64') others.push(`node_modules/${name}/bin/napi-v6/${os}/${cpu}/onnxruntime_binding.node`);
    }
    for (const rel of others) if (!own.includes(rel)) assert.equal(ships(rel), false, `${rel} must not ship`);
  });

  test(`${platform} ${arch}: files nothing loads stay out`, () => {
    for (const rel of [
      'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm',
      'node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm',
      'node_modules/@huggingface/transformers/dist/transformers.web.js',
      'node_modules/node-llama-cpp/llama/gitRelease.bundle',
      'node_modules/better-sqlite3/deps/sqlite3/sqlite3.c',
      'node_modules/better-sqlite3/build/Release/obj/gen/sqlite3/sqlite3.c',
      'node_modules/better-sqlite3/bin/darwin-x64-148/better-sqlite3.node',
      'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm',
      'node_modules/openai/index.js',
      'node_modules/js-tiktoken/dist/index.js',
      'node_modules/js-tiktoken/dist/ranks/o200k_base.js',
      'node_modules/pdfjs-dist/build/pdf.mjs',
      'node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs',
    ]) assert.equal(ships(rel), false, `${rel} must not ship`);
  });
}

// 633 MB in 3.3.3. The packaged app asks for the CPU build on Windows
// (electron/rag/llamaCppOptions.ts says why), so nothing loads these.
test('win32 x64: llama.cpp ships for the CPU, without the CUDA and Vulkan builds', () => {
  const ships = shipper('win32', 'x64');
  assert.equal(ships('node_modules/@node-llama-cpp/win-x64/bins/win-x64/llama-addon.node'), true);
  assert.equal(ships('node_modules/@node-llama-cpp/win-x64/package.json'), true);
  for (const name of ['win-x64-cuda', 'win-x64-cuda-ext', 'win-x64-vulkan']) {
    assert.equal(ships(`node_modules/@node-llama-cpp/${name}/bins/${name}/llama-addon.node`), false, name);
  }
  // An ARM PC that builds the x64 installer has its own there too (22 MB in the released 3.3.3).
  assert.equal(ships('node_modules/@node-llama-cpp/win-arm64/bins/win-arm64/llama-addon.node'), false, 'win-arm64');
});

test('there is one file list, and no include pattern in it names node_modules', () => {
  for (const key of Object.values(PLATFORMS)) assert.equal(build[key].files, undefined, `${key}: a list of its own would stand beside build.files`);
  assert.deepEqual(build.files.filter((f) => !f.startsWith('!') && f !== 'node_modules' && f.includes('node_modules')), []);

  // What happens otherwise, so that the rule above is not taken for a matter of taste.
  const withOwnList = shipper('darwin', 'arm64', { ...build, mac: { ...build.mac, files: ['!**/*.map'] } });
  assert.equal(withOwnList('src/App.tsx'), true);
});
