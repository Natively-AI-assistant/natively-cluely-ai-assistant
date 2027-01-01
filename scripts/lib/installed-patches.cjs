// Are the changes in patches/ really in node_modules?
//
// `npm install` puts them there (patch-package, in postinstall). After a plain
// `git pull` a new patch is not installed, and nothing says so: the app builds and
// ships without it. Read by scripts/verify-packaged-local-assets.mjs before packaging.
//
// Plain Node, the same on macOS and Windows.
const fs = require('fs');
const path = require('path');

const lines = (text) => text.replace(/\r\n/g, '\n').split('\n');

/** The files a patch changes, each with the passages it has once the patch is in. */
function readPatch(text) {
  const files = [];
  let file = null;
  let passage = null;
  for (const line of lines(text)) {
    if (line.startsWith('diff --git ')) { file = null; passage = null; continue; }
    if (!passage && line.startsWith('+++ b/')) { file = { name: line.slice(6).trim(), passages: [] }; files.push(file); continue; }
    if (file && line.startsWith('@@ ')) { passage = []; file.passages.push(passage); continue; }
    if (passage && (line.startsWith('+') || line.startsWith(' '))) passage.push(line.slice(1));
  }
  return files;
}

/** [{ patch, file }] for every file that does not have what its patch gives it. */
function missingPatches(rootDir) {
  const dir = path.join(rootDir, 'patches');
  if (!fs.existsSync(dir)) return [];
  const missing = [];
  for (const patch of fs.readdirSync(dir).filter((f) => f.endsWith('.patch')).sort()) {
    for (const { name, passages } of readPatch(fs.readFileSync(path.join(dir, patch), 'utf8'))) {
      const installed = path.join(rootDir, ...name.split('/'));
      const text = fs.existsSync(installed) ? `\n${lines(fs.readFileSync(installed, 'utf8')).join('\n')}\n` : '';
      if (!passages.every((p) => text.includes(`\n${p.join('\n')}\n`))) missing.push({ patch, file: name });
    }
  }
  return missing;
}

module.exports = { missingPatches };
