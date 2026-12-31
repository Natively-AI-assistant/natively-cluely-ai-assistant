// A built file that the packaged app opens by path has to be in build.files (2026-12-24).
//
// dist-electron/ no longer ships whole: main.js already contains every module, and
// only the files listed in scripts/lib/runtime-files.cjs go into the app. Everything
// else is there for the tests. A new worker, preload or data file that is opened by
// path and not listed would work in development and be missing for every customer,
// so this follows the names written in the shipped bundles, starting at the app's
// entry, and wants each built file they name to be listed.
//
// The same for packages: build.files leaves out those that are bundled into main.js,
// so every package a shipped bundle can still load by name, and everything that one
// depends on, has to pass electron-builder's filter on both systems.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { shipper } from '../../../scripts/__tests__/packageFilter.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { UNPACKED_SCRIPTS, PACKED_FILES } = createRequire(import.meta.url)(path.join(root, 'scripts/lib/runtime-files.cjs'));
const LISTED = new Set([...UNPACKED_SCRIPTS, ...PACKED_FILES]);

/** Every built file by its name, without folders and source maps. */
function builtFiles(dir = 'dist-electron', found = new Map()) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) builtFiles(rel, found);
    else if (!/\.(?:map|v8cache)$/.test(entry.name)) found.set(entry.name, [...(found.get(entry.name) ?? []), rel]);
  }
  return found;
}

/** The built files that quoted text in a bundle names. */
function namedIn(text, built) {
  const named = new Set();
  // Not `"node_modules/ws/lib/constants.js"(exports)`: esbuild's own label of a bundled module.
  for (const [, , quoted] of text.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){1,200}?)\1(?!\s*\()/g)) {
    const [folder, name] = ['', ...quoted.split(/[\\/]+/)].slice(-2);
    for (const rel of built.get(name) ?? []) {
      // "build/src/index.js" out of a package's own package.json is no index.js of ours.
      if (/^[\w-]+$/.test(folder) && folder !== rel.split('/').at(-2)) continue;
      named.add(rel);
    }
  }
  return named;
}

// Names that main.js writes for something else than a built file.
const NOT_OURS = new Map([
  ['cli.js', /"node_modules",\s*"@electron",\s*"rebuild",\s*"lib",\s*"cli\.js"/], // nativeArchGate, development only
]);

test('every built file that a shipped bundle names ships', () => {
  const built = builtFiles();
  const missing = [];
  const seen = new Set(['dist-electron/electron/launch.js']);
  for (const file of seen) {
    if (!/\.(?:js|html)$/.test(file)) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const rel of namedIn(text, built)) {
      const other = NOT_OURS.get(path.posix.basename(rel));
      if (other && text.split(`"${path.posix.basename(rel)}"`).length === 2 && other.test(text)) continue;
      if (!LISTED.has(rel)) missing.push(`${rel}, named in ${file}`);
      else seen.add(rel);
    }
  }
  assert.deepEqual(missing, [], 'add it to scripts/lib/runtime-files.cjs and to build.files in package.json');
  assert.deepEqual([...LISTED].filter((rel) => !seen.has(rel)), [], 'listed, but nothing opens it any more');
});

test('the scan sees a new worker, however its path is written', () => {
  const built = new Map([['newWorker.js', ['dist-electron/electron/rag/newWorker.js']]]);
  for (const text of [
    'path.join(__dirname, "newWorker.js")',
    "resolveBundledScript(__dirname, ['rag', 'newWorker.js'], {})",
    'new Worker(`${dir}/rag/newWorker.js`)',
    'fork("rag\\\\newWorker.js")',
  ]) assert.deepEqual([...namedIn(text, built)], ['dist-electron/electron/rag/newWorker.js'], text);
  assert.equal(namedIn('"node_modules/x/newWorker.js"(exports2, module2) {', built).size, 0);
  assert.equal(namedIn('main: "build/src/newWorker.js",', built).size, 0);
});

/** The packages that code in a bundle loads by name: require("x"), import("x"), require.resolve("x/y"). */
function loadedBy(text) {
  const names = new Set();
  for (const [line] of text.matchAll(/^.*\b(?:require|import|resolve)\(\s*["'`].*$/gm)) {
    if (/^\s*(?:\*|\/\/)/.test(line)) continue; // an example in a bundled package's comment
    for (const [, name] of line.matchAll(/(?:require|import|resolve)\(\s*["'`]((?:@[\w.-]+\/)?[\w.-]+)(?:\/[^"'`]*)?["'`]\s*\)/g)) names.add(name);
  }
  return names;
}

/** `names` and all they depend on, as folders under the project. A package that is not installed here is left out. */
function withDependencies(names) {
  const folder = (from, name) => {
    for (let dir = from; ; dir = path.posix.dirname(dir)) {
      const at = path.posix.join(dir, 'node_modules', name);
      if (fs.existsSync(path.join(root, at, 'package.json'))) return at;
      if (dir === '.') return null;
    }
  };
  const found = new Map();
  const todo = [...names].map((name) => ['.', name]);
  while (todo.length) {
    const [from, name] = todo.pop();
    const at = folder(from, name);
    if (!at || found.has(at)) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(root, at, 'package.json'), 'utf8'));
    found.set(at, pkg);
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) todo.push([at, dep]);
  }
  return found;
}

// A dependency of transformers.js that only its browser build loads.
const BROWSER_ONLY = 'node_modules/onnxruntime-web';

// llama.cpp's builds for graphics cards, about 600 MB. The installed app cannot use them:
// node-llama-cpp tries one out in a child started from the app's own exe, and with the
// runAsNode fuse off that child is a second Natively. Run on an RTX 2050 (2026-12-27):
// fuse off, the CPU build after a second app start; fuse on, Vulkan. So Windows asks
// for the CPU build, and only while it does may these be missing.
const { llamaCppOptions } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/rag/llamaCppOptions.js'));
const NOT_USED = (platform) => (platform === 'win32' && llamaCppOptions(platform).gpu === false
  ? /^node_modules\/@node-llama-cpp\/win-x64-(?:cuda|cuda-ext|vulkan)$/ : /^$/);

const bundles = () => [...LISTED].filter((rel) => rel.endsWith('.js')).map((rel) => fs.readFileSync(path.join(root, rel), 'utf8'));

for (const [platform, arch] of [['darwin', 'arm64'], ['darwin', 'x64'], ['win32', 'x64']]) {
  test(`${platform} ${arch}: every package a shipped bundle can load ships, with all it depends on`, () => {
    const ships = shipper(platform, arch);
    const packages = withDependencies(new Set(bundles().flatMap((text) => [...loadedBy(text)])));
    assert.ok(packages.size > 200, `${packages.size} packages`);
    for (const must of ['better-sqlite3', 'sharp', 'pdf-parse', 'pdfjs-dist', '@huggingface/transformers', 'node-llama-cpp', 'js-tiktoken', '@napi-rs/canvas']) {
      assert.ok(packages.has(`node_modules/${must}`), `${must} is loaded by name`);
    }
    const fits = (list, value) => !list || (list.includes(value) || (!list.includes(`!${value}`) && list.every((v) => v.startsWith('!'))));
    // @node-llama-cpp/mac-arm64-metal says it is for both CPUs, but is only looked for on Apple Silicon.
    const forThisCpu = (at, pkg) => fits(pkg.cpu, arch) && !new RegExp(`-${arch === 'x64' ? 'arm64' : 'x64'}\\b`).test(at);
    const missing = [...packages]
      .filter(([at, pkg]) => fits(pkg.os, platform) && forThisCpu(at, pkg) && !`${at}/`.startsWith(`${BROWSER_ONLY}/`))
      .map(([at]) => at)
      .filter((at) => !NOT_USED(platform).test(at))
      .filter((at) => !ships(`${at}/package.json`));
    assert.deepEqual(missing, [], 'build.files in package.json leaves it out');
    if (platform === 'win32') assert.ok(ships('node_modules/@node-llama-cpp/win-x64/package.json'), 'the CPU build ships');
  });
}

test('the builds of transformers.js that Node loads do not load onnxruntime-web', () => {
  for (const file of ['transformers.node.mjs', 'transformers.node.cjs']) {
    const text = fs.readFileSync(path.join(root, 'node_modules/@huggingface/transformers/dist', file), 'utf8');
    assert.match(text, /(?:from|require\()\s*["']onnxruntime-node["']/, file);
    assert.doesNotMatch(text, /(?:from|require\(|import\()\s*["']onnxruntime-web/, file);
  }
});

test('the package scan reads code, not the examples in comments', () => {
  assert.deepEqual([...loadedBy('  * import { x } from "a"; const y = require("in-a-comment");\nconst z = __toESM(require("@scope/pkg/file.js")), w = await import("other");\n  // require("old")\nreq.resolve("tesseract.js/src/x.js")')], ['@scope/pkg', 'other', 'tesseract.js']);
});

test('all of them were built', () => {
  for (const rel of LISTED) assert.ok(fs.existsSync(path.join(root, rel)), rel);
});
