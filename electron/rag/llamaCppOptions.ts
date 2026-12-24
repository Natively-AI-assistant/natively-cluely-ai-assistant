// How the two GGUF workers (localEmbeddingWorker, ggufRerankerWorker) start
// llama.cpp. One place, so they cannot differ.

/**
 * `build: 'never'`: a packaged app must never try to compile llama.cpp on a
 * user's machine. If the prebuilt binary for this platform is missing, failing
 * is the correct outcome; a silent source build is not.
 *
 * Windows, `gpu: false` (2026-12-24). node-llama-cpp tries a CUDA or Vulkan
 * build in a child process first, `child_process.fork(process.execPath)`, and only
 * on Windows (getShouldTestBinaryBeforeLoading in its getLlama.js). The packaged
 * app has Electron's runAsNode fuse off (scripts/electron-fuses.cjs), so that
 * child is not Node but a second Natively: it loses the single-instance lock, the
 * running app shows its window and takes the focus, in the middle of a call, and
 * the test counts as failed. Twice per model load, and the CPU build was used in
 * the end every time. So the CPU build is asked for directly, and the GPU
 * packages are not shipped (package.json, build.win.files).
 *
 * macOS keeps the library's own choice: Metal on Apple silicon, loaded without a
 * child process.
 */
export function llamaCppOptions(platform: NodeJS.Platform = process.platform): { build: 'never'; logLevel: 'error'; gpu?: false } {
  return { build: 'never', logLevel: 'error', ...(platform === 'win32' ? { gpu: false as const } : {}) };
}
