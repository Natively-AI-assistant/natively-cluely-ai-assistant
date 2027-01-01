// Writes main.js's V8 code cache (electron/utils/mainCodeCache.ts). Run by
// build-electron.js with Electron's own Node, because the cache is only good for
// the exact V8 that made it. Compiles main.js, never runs it.
const path = require('node:path');

const mainFile = path.resolve(process.argv[2]);
const { writeCodeCache } = require(path.join(path.dirname(mainFile), 'utils', 'mainCodeCache.js'));
const bytes = writeCodeCache(mainFile);
console.log(`[build-electron] main.js code cache: ${(bytes / 1048576).toFixed(1)} MB for ${process.platform}-${process.arch}, V8 ${process.versions.v8}`);
