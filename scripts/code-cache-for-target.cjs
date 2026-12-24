/**
 * electron-builder `afterExtract` hook: main.js compiled ahead of time
 * (electron/utils/mainCodeCache.ts) for a package of another CPU.
 *
 * scripts/build-electron.js makes that cache for the computer it runs on. Both
 * Mac apps are built on Apple silicon, so the Intel one had none and compiled
 * 21 MB at every launch (2026-12-25). When this hook runs, electron-builder has
 * unpacked the package's own Electron and has not collected the app's files yet,
 * so that very Electron makes the cache, as plain Node, through Rosetta here.
 *
 * Only ever a shortcut: whatever goes wrong (no Rosetta, a CPU this computer
 * cannot run) is logged, and the app compiles main.js at launch, as before.
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { Arch } = require('builder-util');

const root = path.resolve(__dirname, '..');
const mainFile = path.join(root, 'dist-electron', 'electron', 'main.js');

/** The unpacked Electron, which still has its own name at this point. */
function electronOf({ appOutDir, electronPlatformName }) {
  return electronPlatformName === 'darwin'
    ? path.join(appOutDir, 'Electron.app', 'Contents', 'MacOS', 'Electron')
    : path.join(appOutDir, 'electron.exe');
}

module.exports = async function afterExtract(context, { run = execFileSync, host = process } = {}) {
  const arch = Arch[context.arch];
  // This computer's own was made by build-electron.js; another system's Electron does not run here.
  if (context.electronPlatformName !== host.platform || arch === host.arch) return;
  const { NODE_OPTIONS, ...env } = process.env;
  try {
    run(electronOf(context), [path.join(__dirname, 'make-main-code-cache.cjs'), mainFile], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'inherit', 'inherit'],
      timeout: 180000, // the first start of an Intel Electron under Rosetta is translated first
      windowsHide: true,
    });
  } catch (err) {
    console.warn(`[afterExtract] No code cache for ${host.platform}-${arch}, so that app compiles main.js at launch: ${err.message}`);
  }
};
