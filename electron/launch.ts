// The app's entry point (package.json "main"). It only starts main.js, from its
// code cache when the build left one: see utils/mainCodeCache.ts. Everything
// else, the native-arch gate first, stays in main.ts.
import path from 'node:path';
import { runWithCodeCache } from './utils/mainCodeCache';

const started = performance.now();
const how = runWithCodeCache(path.join(__dirname, 'main.js'), module);
console.log(`[Launch] main.js loaded in ${Math.round(performance.now() - started)} ms (${how})`);
