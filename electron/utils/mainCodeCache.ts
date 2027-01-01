// main.js, already compiled.
//
// V8 spends about 110 ms compiling the 21 MB main bundle at every launch, and
// keeps about 20 MB more for it, before a line of Natively runs. The build
// (scripts/build-electron.js) compiles it once and saves V8's own code cache
// next to it; launch.ts hands that to V8 (2026-12-24).
//
// The cache is part of the app, never written on the user's computer. Packaged,
// it is inside app.asar, which Electron checks against the hash in the signed
// app (scripts/electron-fuses.cjs). A cache in the user-data folder, as Node's
// module.enableCompileCache keeps, would let anyone run changed code as
// Natively and undo what those fuses are for.
//
// Only ever a shortcut: a missing, stale or foreign cache means main.js is
// compiled as before. V8 rejects a cache of another V8 version or other flags,
// but compares only the LENGTH of the source, does not check the cache's own
// contents, and lays its bytecode out per CPU. So this file does: the name
// carries platform and CPU, the header main.js's size and checksum and the
// checksum of the data (about 1 ms for all of it).

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';

const MAGIC = Buffer.from('NVCC0002', 'latin1');
const HEADER_BYTES = MAGIC.length + 12;
/** The parameters of Node's own CommonJS wrapper. */
const CJS_PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

export function codeCachePath(mainFile: string, platform: string = process.platform, arch: string = process.arch): string {
  return mainFile.replace(/\.js$/, `.${platform}-${arch}.v8cache`);
}

function header(source: Buffer, data: Buffer): Buffer {
  const head = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(head);
  head.writeUInt32LE(source.length, MAGIC.length);
  head.writeUInt32LE(zlib.crc32(source), MAGIC.length + 4);
  head.writeUInt32LE(zlib.crc32(data), MAGIC.length + 8);
  return head;
}

/** The V8 data for exactly this source, or null. */
export function readCodeCache(file: Buffer, source: Buffer): Buffer | null {
  if (file.length <= HEADER_BYTES) return null;
  const data = file.subarray(HEADER_BYTES);
  return file.subarray(0, HEADER_BYTES).equals(header(source, data)) ? data : null;
}

/**
 * Compiled as Node's own loader does: the same wrapper parameters, so stack
 * traces keep their lines and columns, and import() resolving from the file.
 */
function compile(source: Buffer, filename: string, extra: { cachedData?: Buffer; produceCachedData?: boolean }) {
  return vm.compileFunction(source.toString('utf8'), CJS_PARAMS, {
    filename,
    importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    ...extra,
  }) as ReturnType<typeof vm.compileFunction> & { cachedData?: Buffer; cachedDataRejected?: boolean };
}

/** Build time: compiles `mainFile` without running it and saves the cache. Returns its size. */
export function writeCodeCache(mainFile: string): number {
  const source = fs.readFileSync(mainFile);
  const { cachedData } = compile(source, mainFile, { produceCachedData: true });
  if (!cachedData) throw new Error('V8 produced no code cache');
  const out = Buffer.concat([header(source, cachedData), cachedData]);
  fs.writeFileSync(codeCachePath(mainFile), out);
  return out.length;
}

export type MainLoad = 'cache' | 'cache-rejected' | 'plain';

/**
 * Runs `mainFile` as require() would, from its code cache when there is a good
 * one. Anything wrong with the cache falls back to require(); an error thrown
 * by main.js itself is main.js's, and is never answered by running it twice.
 */
export function runWithCodeCache(mainFile: string, parent: NodeModule): MainLoad {
  const nodeRequire = Module.createRequire(mainFile);
  let compiled: ReturnType<typeof compile> | null = null;
  try {
    if (process.env.NATIVELY_CODE_CACHE !== '0') {
      const file = fs.readFileSync(codeCachePath(mainFile));
      const source = fs.readFileSync(mainFile);
      const cachedData = readCodeCache(file, source);
      if (cachedData) compiled = compile(source, mainFile, { cachedData });
    }
  } catch {
    compiled = null;
  }
  if (!compiled) {
    nodeRequire(mainFile);
    return 'plain';
  }

  const loader = Module as unknown as {
    _cache: Record<string, NodeModule | undefined>;
    _nodeModulePaths(from: string): string[];
  };
  const mod = new Module(mainFile, parent) as NodeModule;
  mod.filename = mainFile;
  mod.paths = loader._nodeModulePaths(path.dirname(mainFile));
  loader._cache[mainFile] = mod;
  try {
    compiled.call(mod.exports, mod.exports, nodeRequire, mod, mainFile, path.dirname(mainFile));
  } catch (err) {
    delete loader._cache[mainFile];
    throw err;
  }
  mod.loaded = true;
  return compiled.cachedDataRejected ? 'cache-rejected' : 'cache';
}
