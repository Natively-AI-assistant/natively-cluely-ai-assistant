/**
 * Does a finished app.asar hold every library that its libraries ask for?
 *
 * electron-builder asks `npm list` which libraries to ship and only warns when
 * one cannot be found. 4.0.0 for Intel Macs went out without @xmldom/xmldom, so
 * mammoth could not read a Word file (2027-01-02). The cause was a link inside
 * node_modules that led back to node_modules: npm then reads every library twice
 * and, depending on how busy the disk is, forgets some. `ln -s <repo>/node_modules
 * node_modules`, run a second time in a worktree, makes such a link.
 *
 * Used while packaging (scripts/after-pack.cjs, before signing) and on a finished
 * package (scripts/verify-packaged-local-assets.mjs). Same for macOS and Windows.
 */
const fs = require('fs');
const path = require('path');

const PACKAGE_JSON = path.join(__dirname, '..', '..', 'package.json');

/** Which libraries build.files leaves out whole: main.js has them built in, or nothing loads them. */
function leftOutOnPurpose(buildFiles) {
  const names = buildFiles.flatMap((rule) => {
    const match = /^!\*\*\/node_modules\/(?:\{([^{}*]+)\}|([^{}*]+))\/\*\*$/.exec(rule);
    return match ? (match[1] || match[2]).split(',') : [];
  });
  return (name) => names.some((left) => name === left || name.startsWith(`${left}/`));
}

/** The file list of an app.asar, and a reader for its JSON files (null when one cannot be read). */
function openAsar(file) {
  const fd = fs.openSync(file, 'r');
  const read = (length, position) => {
    const buffer = Buffer.alloc(length);
    if (fs.readSync(fd, buffer, 0, length, position) !== length) throw new Error(`${file} is cut off`);
    return buffer;
  };
  try {
    const head = read(16, 0);
    const root = JSON.parse(read(head.readUInt32LE(12), 16).toString('utf8'));
    const bodies = 8 + head.readUInt32LE(4);
    const readJson = (entry, rel) => {
      try {
        const body = entry.unpacked
          ? fs.readFileSync(path.join(`${file}.unpacked`, ...rel.split('/')))
          : read(entry.size, bodies + Number(entry.offset));
        const value = JSON.parse(body.toString('utf8'));
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
      } catch {
        return null;
      }
    };
    return { root, readJson, close: () => fs.closeSync(fd) };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

/**
 * Every library in the package that lacks one it needs, looked up the way Node
 * does: the nearest node_modules first. Optional libraries may be absent, they
 * are for other systems.
 *
 * @returns {string[]} e.g. ['@xmldom/xmldom (needed by mammoth)']
 */
function missingPackedDependencies(asarFile, buildFiles = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')).build.files) {
  const leftOut = leftOutOnPurpose(buildFiles);
  const asar = openAsar(asarFile);
  const problems = new Set();
  const child = (node, name) => name.split('/').reduce((at, part) => at?.files?.[part], node);

  /** `folders` are the node_modules folders that Node would search from here, nearest first. */
  const visit = (node, rel, folders) => {
    const own = node.files.node_modules;
    const searched = own?.files ? [own, ...folders] : folders;
    const manifestPath = rel ? `${rel}/package.json` : 'package.json';
    const manifest = node.files['package.json'] && asar.readJson(node.files['package.json'], manifestPath);
    if (!manifest) {
      problems.add(`${manifestPath} cannot be read`);
    } else {
      for (const name of Object.keys(manifest.dependencies || {})) {
        if (manifest.optionalDependencies?.[name] || leftOut(name)) continue;
        if (!searched.some((folder) => child(folder, `${name}/package.json`))) problems.add(`${name} (needed by ${manifest.name})`);
      }
    }
    for (const [name, entry] of Object.entries(own?.files || {})) {
      const packages = name.startsWith('@') ? Object.entries(entry.files || {}).map(([sub, it]) => [`${name}/${sub}`, it]) : [[name, entry]];
      for (const [id, it] of packages) {
        // electron-builder keeps the empty folder of a library whose files are all left out.
        if (it.files && !(leftOut(id) && !it.files['package.json'])) visit(it, `${rel ? `${rel}/` : ''}node_modules/${id}`, searched);
      }
    }
  };
  try {
    visit(asar.root, '', []);
  } finally {
    asar.close();
  }
  return [...problems].sort();
}

const HOW_TO_FIX =
  'Look for a link inside node_modules that leads back to it (often node_modules/node_modules), remove the link and package again.';

/** electron-builder afterPack step: stop before signing when the package lacks a library. */
async function assertDependenciesForAfterPack(context) {
  const resources = context.electronPlatformName === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const missing = missingPackedDependencies(path.join(resources, 'app.asar'));
  if (missing.length > 0) {
    throw new Error(`[packed-dependencies] The package lacks libraries it needs:\n  ${missing.join('\n  ')}\n${HOW_TO_FIX}`);
  }
  console.log('[packed-dependencies] every library in the package finds the ones it needs.');
}

module.exports = { HOW_TO_FIX, assertDependenciesForAfterPack, leftOutOnPurpose, missingPackedDependencies };
