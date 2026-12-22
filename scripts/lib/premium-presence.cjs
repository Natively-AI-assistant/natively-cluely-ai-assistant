// premium/ is a private git submodule. A plain clone of the public repository
// (no access, or no --recurse-submodules) leaves the folder empty. Development
// builds then build the open-source core on their own (scripts/build-electron.js):
// imports from premium/ stay unresolved and the app runs without the features
// whose code lives there. An installer must never be made that way, so the build
// leaves a marker in dist-electron and scripts/package-app.js refuses to package
// while premium/ is missing or the marker is there.
//
// Plain Node: same behaviour on macOS and Windows.

const fs = require('fs');
const path = require('path');

/** File in dist-electron that marks a build made without premium/. */
const CORE_ONLY_MARKER = 'core-only-build.json';

/** True when the premium submodule's Electron sources are checked out. */
function premiumPresent(rootDir) {
    return fs.existsSync(path.join(rootDir, 'premium', 'electron'));
}

/** Write the marker for a core-only build, remove it for a full build. */
function recordCoreOnlyBuild(outDir, coreOnly) {
    const markerPath = path.join(outDir, CORE_ONLY_MARKER);
    if (coreOnly) {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(markerPath, `${JSON.stringify({ premium: false })}\n`);
    } else {
        fs.rmSync(markerPath, { force: true });
    }
}

/**
 * Why packaging would ship an app without premium, or null when it would not.
 * @param {string} rootDir repository root
 */
function premiumPackagingProblem(rootDir) {
    if (!premiumPresent(rootDir)) {
        return 'premium/ is not checked out, so the app would ship without its premium features. Run `git submodule update --init -- premium`, then build again.';
    }
    if (fs.existsSync(path.join(rootDir, 'dist-electron', CORE_ONLY_MARKER))) {
        return 'dist-electron was built without premium/. Run `npm run build:electron` again now that premium/ is checked out.';
    }
    return null;
}

module.exports = {
    CORE_ONLY_MARKER,
    premiumPresent,
    recordCoreOnlyBuild,
    premiumPackagingProblem,
};
