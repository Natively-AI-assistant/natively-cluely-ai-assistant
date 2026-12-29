// Three release scripts that no longer did their job:
//   write-mac-update-manifest.mjs  looked for zip names the build stopped making in 3.0.0;
//   publish-github-release.mjs     --backfill used an electron-builder module that is gone, and
//                                  found out only after downloading the archive (about 1 GB);
//   release-gate.mjs               passed a version nobody had tagged, the very incident (2.8.0)
//                                  it was written for, and did not see tags written V3.3.3.
//
// The real scripts run on small files in a temp folder. `gh` is a stand-in: nothing is uploaded.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as publisher from '../publish-github-release.mjs';
import { renderCask } from '../render-homebrew-cask.mjs';
import { renderMacUpdateManifest } from '../write-mac-update-manifest.mjs';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha512 = (bytes) => crypto.createHash('sha512').update(bytes).digest('base64');

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'natively-release-scripts-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('write-mac-update-manifest finds the zips under the names the build gives them', (t) => {
  const dir = tempDir(t);
  // The names electron-builder gave the zips of 3.3.3, with another version.
  fs.writeFileSync(path.join(dir, 'Natively-9.9.9-x64.zip'), 'intel');
  fs.writeFileSync(path.join(dir, 'Natively-9.9.9-arm64.zip'), 'apple silicon');
  const script = path.join(SCRIPTS, 'write-mac-update-manifest.mjs');
  const r = spawnSync(process.execPath, [script, '--version', '9.9.9', '--out-dir', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(publisher.parseManifestFiles(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8')), [
    { url: 'Natively-9.9.9-x64.zip', sha512: sha512('intel'), size: 5 },
    { url: 'Natively-9.9.9-arm64.zip', sha512: sha512('apple silicon'), size: 13 },
  ]);
});

test('the installed electron-builder has the blockmap writer --backfill needs', async (t) => {
  const file = path.join(tempDir(t), 'update.zip');
  const bytes = crypto.randomBytes(200_000);
  fs.writeFileSync(file, bytes);
  const info = await publisher.loadBlockmapBuilder()(file, 'gzip', `${file}.blockmap`);
  assert.equal(info.size, bytes.length);
  assert.equal(info.sha512, sha512(bytes));
  assert.equal(publisher.blockmapCoveredSize(fs.readFileSync(`${file}.blockmap`)), bytes.length);
  assert.ok(fs.readFileSync(file).equals(bytes), 'the archive itself is not touched');
});

/**
 * `--backfill` of a release that lives in a folder. `gh` is the only program on the PATH of the
 * script, so no real one can be reached. `repo`: the checkout the script runs in.
 */
function backfill(t, repo) {
  const dir = tempDir(t);
  const remote = path.join(dir, 'remote');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(remote);
  fs.mkdirSync(bin);
  const files = ['x64', 'arm64'].map((arch) => {
    const bytes = crypto.randomBytes(200_000);
    const url = `Natively-9.9.9-${arch}.zip`;
    fs.writeFileSync(path.join(remote, url), bytes);
    return { url, sha512: sha512(bytes), size: bytes.length };
  });
  fs.writeFileSync(path.join(remote, 'latest-mac.yml'), renderMacUpdateManifest({ version: '9.9.9', files, releaseDate: 'D' }));

  const log = path.join(dir, 'gh.log');
  fs.writeFileSync(path.join(dir, 'gh.cjs'), `const fs = require('fs'), path = require('path');
const [verb, tag, ...rest] = process.argv.slice(3);
const option = (name) => rest[rest.indexOf(name) + 1];
const remote = ${JSON.stringify(remote)};
fs.appendFileSync(${JSON.stringify(log)}, [verb, ...rest].join(' ') + '\\n');
if (verb === 'view') {
  const assets = fs.readdirSync(remote).map((name) => ({ name, size: fs.statSync(path.join(remote, name)).size }));
  console.log(JSON.stringify({ isDraft: false, tagName: tag, assets }));
} else if (verb === 'list') console.log('[]');
else if (verb === 'upload') fs.copyFileSync(rest.at(-1), path.join(remote, path.basename(rest.at(-1))));
else if (option('--output') === '-') process.stdout.write(fs.readFileSync(path.join(remote, option('--pattern'))));
else fs.copyFileSync(path.join(remote, option('--pattern')), path.join(option('--dir'), option('--pattern')));
`);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'gh.cjs')}" "$@"\n`, { mode: 0o755 });

  const script = path.join(repo, 'scripts', 'publish-github-release.mjs');
  const r = spawnSync(process.execPath, [script, '--platform', 'mac', '--backfill', '--tag', 'v9.9.9'], {
    encoding: 'utf8',
    env: { PATH: bin, TMPDIR: dir },
  });
  return { ...r, remote, archivesFetched: (fs.readFileSync(log, 'utf8').match(/^download .*\.zip/gm) ?? []).length };
}

// The stand-in is a shell script, which spawnSync cannot start on Windows.
const posix = { skip: process.platform === 'win32' && 'needs a POSIX stand-in for gh' };

test('--backfill gives a release its missing blockmaps', posix, (t) => {
  const r = backfill(t, path.resolve(SCRIPTS, '..'));
  assert.equal(r.status, 0, r.stderr);
  for (const zip of ['Natively-9.9.9-x64.zip', 'Natively-9.9.9-arm64.zip']) {
    assert.equal(publisher.blockmapCoveredSize(fs.readFileSync(path.join(r.remote, `${zip}.blockmap`))), 200_000);
  }
});

test('--backfill without the blockmap writer stops before it downloads an archive', posix, (t) => {
  const repo = tempDir(t); // no node_modules here
  for (const f of ['package.json', 'scripts/publish-github-release.mjs', 'scripts/lib/is-entry-script.mjs']) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.copyFileSync(path.resolve(SCRIPTS, '..', f), path.join(repo, f));
  }
  const r = backfill(t, repo);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Cannot find module 'app-builder-lib/);
  assert.equal(r.archivesFetched, 0);
});

test('publish-github-release: without --tag, the tag is spelled like every release since 2.9.2', (t) => {
  const dir = tempDir(t);
  const files = [{ url: 'Natively-9.9.9-x64.zip', sha512: 'x', size: 1 }]; // not there, so it stops before it asks GitHub
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), renderMacUpdateManifest({ version: '9.9.9', files, releaseDate: 'D' }));
  const script = path.join(SCRIPTS, 'publish-github-release.mjs');
  const r = spawnSync(process.execPath, [script, '--platform', 'mac', '--dry-run', '--version', '9.9.9', '--out-dir', dir], { encoding: 'utf8', env: { PATH: dir } });
  assert.match(r.stdout, / v9\.9\.9 \(darwin\)/, r.stderr);
  assert.match(r.stderr, /incomplete updater set/);
});

/** What release-gate.mjs says about `version` in a repository with these tags: null = it passes. */
function gate(t, version, tags) {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const f of ['release-gate.mjs', 'disguise-name.cjs']) fs.copyFileSync(path.join(SCRIPTS, f), path.join(dir, 'scripts', f));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
  // Without the GIT_* of a git hook, which would point these commands at the real repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|NATIVELY_)/i.test(k)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'none') });
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'release');
  for (const tag of tags) git('tag', tag);
  // The other checks fail in this empty repository; only the line about the tag is read.
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'release-gate.mjs')], { cwd: dir, env, encoding: 'utf8' });
  assert.match(r.stdout + r.stderr, /[✓✗] [^:\n]*git tag/);
  return /✗ [^:\n]*git tag[^:\n]*: (.*)/.exec(r.stderr)?.[1] ?? null;
}

test('release-gate stops a version that nobody tagged', (t) => {
  assert.match(gate(t, '2.8.0', ['v2.6.0', 'v2.7.0']) ?? 'passes', /no git tag for 2\.8\.0/); // how 2.8.0 went out
  assert.match(gate(t, '3.3.3', []) ?? 'passes', /no git tag for 3\.3\.3/);
  assert.equal(gate(t, '3.3.3', ['v3.3.1', 'v3.3.3']), null);
});

test('release-gate reads tags written with a capital V', (t) => {
  assert.equal(gate(t, '3.3.3', ['v3.3.1', 'V3.3.3']), null);
  assert.match(gate(t, '3.9.0', ['v3.9.0', 'V3.10.0']) ?? 'passes', /3\.9\.0 is BELOW the latest tag v3\.10\.0/);
});

// 2026-12-29: it took createRequire from node:url, where it is not, and ended at its first line
// (the workflow's log for 3.3.3). Importing it here is most of the test.
test('render-homebrew-cask loads, and names both DMGs of a release with their hashes', () => {
  const cask = renderCask({ tag: 'v9.9.9', version: '9.9.9', sha: { arm: 'a'.repeat(64), intel: 'b'.repeat(64) } });
  assert.match(cask, /version "9\.9\.9"/);
  assert.match(cask, /releases\/download\/v#\{version\}\/Natively-#\{version\}#\{arch\}\.dmg/);
  assert.ok(cask.includes('a'.repeat(64)) && cask.includes('b'.repeat(64)));
});
