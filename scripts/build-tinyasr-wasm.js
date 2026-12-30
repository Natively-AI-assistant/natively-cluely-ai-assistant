#!/usr/bin/env node
/**
 * Builds electron/audio/whisper/tinyasr/tinyasr.wasm from TinyASR's source.
 *
 * The result is committed, so nobody needs Rust to build the app, and this
 * script is not part of any build. Run it to move to a newer TinyASR:
 *   1. set COMMIT below (check that commit's LICENSE: Apache-2.0 since ded454fb,
 *      GPL-3.0 before it; the 0.1.0 crate on crates.io is older than that);
 *   2. node scripts/build-tinyasr-wasm.js
 *   3. check TINYASR_REVISION in tinyasr/packs.ts reads with it, and run the
 *      TinyASR tests with NATIVELY_TINYASR_MODELS_DIR set.
 *
 * Needs git, Rust and `rustup target add wasm32-unknown-unknown`. No shell, so
 * the same on macOS and Windows.
 */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = 'https://github.com/dkaraush/tinyasr.git';
const COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
const TARGET = 'wasm32-unknown-unknown';
const outDir = path.join(__dirname, '..', 'electron', 'audio', 'whisper', 'tinyasr');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyasr-wasm-'));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: work, stdio: 'inherit', ...opts });

try {
  // Without models/: 1.3 GB that the build does not read.
  run('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', REPO, '.']);
  run('git', ['sparse-checkout', 'set', '--no-cone', '/*', '!/models/']);
  run('git', ['checkout', '-q', COMMIT]);

  // Relaxed SIMD: its int8 dot product is what the int4 layers run on. Every
  // Electron since 24 (Chromium 114) has it. One flag per item, separated by
  // 0x1f, so a path with spaces stays one flag. The remaps keep this computer's
  // folders out of the shipped file.
  const real = fs.realpathSync(work);
  const flags = [
    '-Ctarget-feature=+simd128,+relaxed-simd',
    '-Cstrip=symbols',
    ...[...new Set([work, real])].map((dir) => `--remap-path-prefix=${dir}=tinyasr`),
    `--remap-path-prefix=${process.env.CARGO_HOME || path.join(os.homedir(), '.cargo')}=cargo`,
  ];
  run('cargo', ['build', '--release', '--target', TARGET], {
    cwd: path.join(work, 'web', 'wasm'),
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') },
  });

  const wasm = fs.readFileSync(path.join(work, 'web', 'wasm', 'target', TARGET, 'release', 'tinyasr_web.wasm'));
  for (const dir of [work, real, os.homedir()]) {
    if (wasm.includes(dir)) throw new Error(`the built file contains a path of this computer: ${dir}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'tinyasr.wasm'), wasm);
  fs.copyFileSync(path.join(work, 'LICENSE'), path.join(outDir, 'LICENSE'));
  console.log(`tinyasr.wasm: ${wasm.length} bytes, sha256 ${crypto.createHash('sha256').update(wasm).digest('hex')}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
