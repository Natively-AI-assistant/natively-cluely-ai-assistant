/**
 * mac-update-manifest.cjs — does latest-mac.yml describe the zips next to it?
 *
 * electron-updater downloads the ZIP and checks it against the sha512 in
 * latest-mac.yml, so a manifest from another build makes every update fail
 * after the download.
 *
 * WHEN TO CALL IT: electron-builder writes latest-mac.yml at the very end of a
 * run, after the afterAllArtifactBuild hook has returned. Inside that hook the
 * file on disk is still the one of the build before, so a check there compares
 * the wrong file: on a second build of the same version it stopped the build
 * with a false "ZIP manifest mismatch" and left the old manifest in place
 * (4.0.1, 2 January 2027). scripts/package-app.js calls this once
 * electron-builder has exited.
 *
 * Pure Node, no shell: the same on macOS and Windows.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** sha512 → base64 in 4 MB steps, so a large zip never sits in memory whole. */
function sha512base64(file) {
  const hash = crypto.createHash('sha512');
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('base64');
}

/**
 * Every zip that a latest*.yml in `outDir` names and that is on disk with
 * another size or sha512. A zip that is not on disk is left alone: a manifest
 * of an older version may sit in the folder after its files were moved away.
 * @returns {Array<{manifest: string, name: string, detail: string}>}
 */
function zipManifestProblems(outDir) {
  let manifests;
  try {
    manifests = fs.readdirSync(outDir).filter((f) => /^latest.*\.yml$/.test(f));
  } catch {
    return [];
  }
  const problems = [];
  for (const manifest of manifests) {
    const txt = fs.readFileSync(path.join(outDir, manifest), 'utf8');
    const re = /- url: (\S+\.zip)\s*\n\s*sha512: ([^\n]+)\s*\n\s*size: (\d+)/g;
    let m;
    while ((m = re.exec(txt)) !== null) {
      const [, name, sha, size] = m;
      const zipPath = path.join(outDir, name);
      if (!fs.existsSync(zipPath)) continue;
      const actualSize = String(fs.statSync(zipPath).size);
      if (actualSize !== size) {
        problems.push({ manifest, name, detail: `size ${size} in the manifest, ${actualSize} on disk` });
        continue;
      }
      const actualSha = sha512base64(zipPath);
      if (actualSha !== sha.trim()) {
        problems.push({
          manifest,
          name,
          detail: `sha512 ${sha.trim().slice(0, 12)}… in the manifest, ${actualSha.slice(0, 12)}… on disk`,
        });
      }
    }
  }
  return problems;
}

/**
 * Print the result and say whether the manifest can be published.
 * @returns {boolean} true when every zip named in a manifest matches it.
 */
function checkMacUpdateManifest(outDir, { log = console } = {}) {
  const problems = zipManifestProblems(outDir);
  if (problems.length === 0) {
    log.log(`[update-manifest] Checked ${outDir}: no zip differs from its update manifest.`);
    return true;
  }
  for (const p of problems) {
    log.error(`[update-manifest] FATAL: ${p.manifest} does not describe ${p.name}: ${p.detail}.`);
  }
  log.error(
    '[update-manifest] The auto-updater would refuse this build. When the zips are the ones to ship, ' +
      'write the manifest from them: node scripts/write-mac-update-manifest.mjs'
  );
  return false;
}

module.exports = { zipManifestProblems, checkMacUpdateManifest, sha512base64 };
