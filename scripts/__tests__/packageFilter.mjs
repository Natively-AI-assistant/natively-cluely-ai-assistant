// What electron-builder puts into a package, asked of electron-builder's own code:
// its merge of the configuration, its patterns and its matcher.

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { getMainFileMatchers } = require('app-builder-lib/out/fileMatcher');
const { expandMacro } = require('app-builder-lib/out/util/macroExpander');
const { doMergeConfigs } = require('app-builder-lib/out/util/config/config');
const packageBuild = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).build;

export const PLATFORMS = { darwin: 'mac', win32: 'win', linux: 'linux' };

/** Does electron-builder ship `rel` in a package for this system and CPU, made on that system? */
export function shipper(platform, arch, options = packageBuild) {
  const appDir = path.join(repoRoot, 'nowhere');
  const key = PLATFORMS[platform];
  const config = doMergeConfigs([structuredClone(options)]);
  const info = {
    config,
    projectDir: appDir,
    buildResourcesDir: 'assets',
    isPrepackedAppAsar: false,
    debugLogger: { isEnabled: false },
  };
  // ${platform} is the building computer's system. Native modules cannot be built
  // for another one, so it is the package's as well.
  const expand = (it) => expandMacro(it.replaceAll('${platform}', platform), arch, {}, { os: key, '/*': '{,/**/*}' });
  const filters = getMainFileMatchers(appDir, path.join(appDir, 'out'), expand, config[key], { info }, path.join(appDir, 'release'), false)
    .map((matcher) => matcher.createFilter());
  const isDir = { isDirectory: () => true };
  const isFile = { isDirectory: () => false };
  const shipsBy = (filter, rel) => {
    const parts = rel.split('/');
    // The walker asks about each folder first and skips the ones refused. It
    // never asks about the root node_modules: packages are collected one by one,
    // each path given as moduleFullFilePath.
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      if (dir === 'node_modules' || /(^|\/)@[^/]+$/.test(dir)) continue;
      const stat = parts[0] === 'node_modules' ? { ...isDir, moduleFullFilePath: dir } : isDir;
      if (!filter(path.join(appDir, dir), stat)) return false;
    }
    const stat = parts[0] === 'node_modules' ? { ...isFile, moduleFullFilePath: rel } : isFile;
    return filter(path.join(appDir, rel), stat);
  };
  // Packages of node_modules go by the first list only (appFileCopier.computeNodeModuleFileSets).
  return (rel) => (rel.startsWith('node_modules/') ? filters.slice(0, 1) : filters).some((filter) => shipsBy(filter, rel));
}
