/**
 * The files of dist-electron/ that the app opens at runtime.
 *
 * scripts/build-electron.js makes every electron/**\/*.ts (and
 * premium/electron/**\/*.ts) an entry point of its own, because the tests load
 * compiled modules one by one. Each entry is bundled with everything it imports,
 * so main.js already contains all of them, and about a thousand files repeat it:
 * 3.3.3 shipped 751 MB of them inside app.asar, 9 of them full copies of the
 * main process (2026-12-24).
 *
 * The app itself only opens the files below: its entry, the scripts it starts by
 * PATH (workers, utility processes, preloads), and three data files. They are
 * listed in package.json build.files, which is what ships.
 *
 * Adding a worker, a preload or any other file the app opens by path? Add it here
 * and to build.files. scripts/__tests__/packaged-runtime-files.test.mjs compares
 * the two, and electron/utils/__tests__/PackagedRuntimeFiles2026_12_24.test.mjs
 * fails when a shipped bundle names a built file that does not ship.
 */

/** Under app.asar.unpacked: started as a worker or a utility process, or read by one from beside it. */
const UNPACKED_SCRIPTS = [
  'dist-electron/electron/audio/whisper/whisperWorker.js',
  'dist-electron/electron/audio/whisper/tinyasr/tinyasr.wasm',
  'dist-electron/electron/llm/routing/routerWorker.js',
  'dist-electron/electron/rag/ggufRerankerWorker.js',
  'dist-electron/electron/rag/localRerankerWorker.js',
  'dist-electron/electron/rag/providers/localEmbeddingWorker.js',
  'dist-electron/electron/services/extensions/host/bootstrap.js',
  'dist-electron/premium/electron/autoAnswer/decider/deciderWorker.js',
];

/** Inside app.asar. */
const PACKED_FILES = [
  'dist-electron/build-info.json',
  'dist-electron/electron/launch.js',
  'dist-electron/electron/main.js',
  'dist-electron/electron/preload.js',
  'dist-electron/electron/audio/riva_asr.proto',
  'dist-electron/electron/audio/fallback/capture.html',
  'dist-electron/electron/audio/fallback/captureWindowPreload.js',
  // A thread that needs pdfjs-dist, pdf-parse and mammoth, which are not unpacked.
  'dist-electron/electron/services/documentTextThread.js',
];

/** main.js compiled ahead of time, for the package's own system and CPU; a build may have none (scripts/build-electron.js). */
const OPTIONAL_GLOBS = ['dist-electron/electron/main.${platform}-${arch}.v8cache'];

module.exports = { UNPACKED_SCRIPTS, PACKED_FILES, OPTIONAL_GLOBS };
