// Tests for scripts/lib/mac-update-manifest.cjs and for WHEN the check runs.
//
// THE BUG THIS GUARDS (4.0.1, 2 January 2027): the signed build's hook
// (scripts/afterAllArtifactBuild.cjs) compared latest-mac.yml with the zips on
// disk. electron-builder writes latest-mac.yml only AFTER that hook returns, so
// the file the hook read was the one left by the build before. A second build of
// the same version therefore compared the earlier build's hashes with the new
// zips, threw "ZIP manifest mismatch" after half an hour of signing and
// notarising, and left the old manifest next to the new zips.
//
// The check now runs in scripts/package-app.js once electron-builder has exited,
// when the manifest on disk is the one of this build.
//
// Temp-dir fixtures only: no macOS, no build, same result on macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { zipManifestProblems, checkMacUpdateManifest } = require('../lib/mac-update-manifest.cjs');

const scriptsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const sha512 = (buf) => crypto.createHash('sha512').update(buf).digest('base64');

function manifest(files) {
  const lines = ['version: 4.0.1', 'files:'];
  for (const f of files) lines.push(`  - url: ${f.url}`, `    sha512: ${f.sha512}`, `    size: ${f.size}`);
  lines.push(`path: ${files[0].url}`, `sha512: ${files[0].sha512}`, "releaseDate: '2027-01-02T10:53:20.661Z'");
  return `${lines.join('\n')}\n`;
}

function withOutDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac manifest '));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const entry = (url, buf) => ({ url, sha512: sha512(buf), size: buf.length });

test('a manifest that names the zips on disk has no problems', () => {
  withOutDir((dir) => {
    const x64 = Buffer.from('x64 zip of this build');
    const arm = Buffer.from('arm64 zip of this build, a little longer');
    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-x64.zip'), x64);
    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-arm64.zip'), arm);
    fs.writeFileSync(
      path.join(dir, 'latest-mac.yml'),
      manifest([entry('Natively-4.0.1-x64.zip', x64), entry('Natively-4.0.1-arm64.zip', arm)])
    );
    assert.deepEqual(zipManifestProblems(dir), []);
  });
});

test('a manifest left by an earlier build of the same version is reported, per zip', () => {
  withOutDir((dir) => {
    const earlier = Buffer.from('zip of the build before');
    const now = Buffer.from('zip of this build, other bytes');
    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-x64.zip'), now);
    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-arm64.zip'), now);
    fs.writeFileSync(
      path.join(dir, 'latest-mac.yml'),
      manifest([entry('Natively-4.0.1-x64.zip', earlier), entry('Natively-4.0.1-arm64.zip', now)])
    );
    const problems = zipManifestProblems(dir);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].manifest, 'latest-mac.yml');
    assert.equal(problems[0].name, 'Natively-4.0.1-x64.zip');
    assert.match(problems[0].detail, new RegExp(`size ${earlier.length} .* ${now.length}`));
  });
});

test('the same size with other bytes is still a mismatch', () => {
  withOutDir((dir) => {
    const earlier = Buffer.from('aaaaaaaa');
    const now = Buffer.from('bbbbbbbb');
    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-x64.zip'), now);
    fs.writeFileSync(path.join(dir, 'latest-mac.yml'), manifest([entry('Natively-4.0.1-x64.zip', earlier)]));
    const problems = zipManifestProblems(dir);
    assert.equal(problems.length, 1);
    assert.match(problems[0].detail, /sha512/);
  });
});

test('a zip that is not on disk is left alone, and so is a folder with no manifest', () => {
  withOutDir((dir) => {
    assert.deepEqual(zipManifestProblems(dir), []);
    fs.writeFileSync(
      path.join(dir, 'latest-mac.yml'),
      manifest([entry('Natively-4.0.0-x64.zip', Buffer.from('an older version, moved away'))])
    );
    assert.deepEqual(zipManifestProblems(dir), []);
  });
  assert.deepEqual(zipManifestProblems(path.join(os.tmpdir(), 'no such release folder 4.0.1')), []);
});

test('the Windows manifest in the same folder is not read as a Mac one', () => {
  withOutDir((dir) => {
    const exe = Buffer.from('installer');
    fs.writeFileSync(path.join(dir, 'Natively-Setup-4.0.1.exe'), Buffer.from('other bytes'));
    fs.writeFileSync(path.join(dir, 'latest.yml'), manifest([entry('Natively-Setup-4.0.1.exe', exe)]));
    assert.deepEqual(zipManifestProblems(dir), []);
  });
});

test('checkMacUpdateManifest says yes or no and names the repair', () => {
  withOutDir((dir) => {
    const lines = [];
    const log = { log: (m) => lines.push(m), error: (m) => lines.push(m) };
    const zip = Buffer.from('zip of this build');
    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-x64.zip'), zip);
    fs.writeFileSync(path.join(dir, 'latest-mac.yml'), manifest([entry('Natively-4.0.1-x64.zip', zip)]));
    assert.equal(checkMacUpdateManifest(dir, { log }), true);

    fs.writeFileSync(path.join(dir, 'Natively-4.0.1-x64.zip'), Buffer.from('built again'));
    lines.length = 0;
    assert.equal(checkMacUpdateManifest(dir, { log }), false);
    const said = lines.join('\n');
    assert.match(said, /Natively-4\.0\.1-x64\.zip/);
    assert.match(said, /write-mac-update-manifest\.mjs/);
  });
});

test('the signed hook no longer checks the manifest: it runs before electron-builder writes it', () => {
  const hook = fs.readFileSync(path.join(scriptsDir, 'afterAllArtifactBuild.cjs'), 'utf8');
  assert.doesNotMatch(hook, /verifyZipManifest\s*\(/);
  assert.doesNotMatch(hook, /ZIP manifest mismatch/);
});

test('package-app.js checks the manifest after electron-builder has exited, for Mac targets only', () => {
  const src = fs.readFileSync(path.join(scriptsDir, 'package-app.js'), 'utf8');
  const builderRun = src.indexOf('run(resolveElectronBuilderCli(), builderArgs)');
  const check = src.indexOf('checkMacUpdateManifest(');
  assert.ok(builderRun > 0, 'package-app.js runs electron-builder');
  assert.ok(check > builderRun, 'the manifest check comes after the electron-builder run');
  const guardAt = src.lastIndexOf("if (builderCode === 0 && targetPlatform === 'darwin')", check);
  assert.ok(guardAt > builderRun, 'only after a build that went through, and only for a Mac target');
  assert.doesNotMatch(src.slice(guardAt, check), /\n}\n/, 'the check sits inside that condition');
});
