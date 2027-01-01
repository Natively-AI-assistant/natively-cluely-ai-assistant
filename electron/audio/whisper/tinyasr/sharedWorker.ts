// electron/audio/whisper/tinyasr/sharedWorker.ts
//
// One loaded TinyASR pack for the microphone and the system audio, through the
// registry Nemotron and Cohere Transcribe use (nemotron/sharedWorkerRegistry.ts).
// Always on: a pass takes a small part of the time it covers, so two channels
// can take turns on one copy.
//
// Nothing is loaded between meetings either: a pack loads in under 0.1 s, so
// ModelPreloader does not warm it, and the worker ends with its last channel.
//
// Main process only. Nothing here depends on the operating system.

import { acquireSharedWorker, sharedWorkerIsRunning, type SharedWorkerFamily } from '../nemotron/sharedWorkerRegistry';

/** Keyed by model id: with a pack per channel (Settings allows it) each pack has its own worker. */
function family(modelId: string): SharedWorkerFamily {
  return {
    stateKey: `__nativelySharedTinyAsrWorkerV1__:${modelId}`,
    label: 'TinyASR',
    sessionLayout: 'tinyasr',
    slotLabel: 'sharedWorkerRegistry/tinyasr',
    // Its network runs in the native module, not in ONNX Runtime. With a slot, two
    // packs beside a speech model that had not ended yet left one side without text.
    usesOnnx: false,
  };
}

/** Starts the shared worker of `modelId`, or joins it. Same contract as acquireSharedNemotronWorker. */
export function acquireSharedTinyAsrWorker(modelId: string, channelId: string, executionProviders: string[], cacheDir: string, workerPath: string) {
  return acquireSharedWorker(family(modelId), modelId, channelId, executionProviders, cacheDir, workerPath);
}

/** True while that worker exists: a channel that starts now loads nothing. */
export function isSharedTinyAsrWorkerRunning(modelId: string): boolean {
  return sharedWorkerIsRunning(family(modelId), modelId);
}
