// electron/audio/whisper/cohere/sharedWorker.ts
//
// One loaded Cohere Transcribe model for both audio channels, as an option.
//
// By default each channel (microphone, system audio) has its own worker and
// its own copy of the model, like Whisper and Parakeet. With sharing on, the
// two LocalWhisperSTT instances join one worker through the registry Nemotron
// already uses (nemotron/sharedWorkerRegistry.ts): one copy of the weights,
// one load, and one queue that runs a pass at a time (whisperTaskQueue.ts).
//
// What that trades, measured on an Apple M4 on 2026-12-16 (10 s clips; the
// full comparison is in the comment on 'cohere-transcribe' in
// utils/onnxThreadConfig.ts): a little over half the memory (Nano 1.26 GB to
// 0.71 GB, 2B 2.19 GB to 1.20 GB) and about half the load time, the same
// speed while one channel speaks, and a later second result while both speak
// at once (Nano 0.2 to 0.7 s later, 2B 1.2 to 1.7 s), because the two
// channels then take turns on one model instead of running side by side. On
// a machine busy with other work the wait grows, so on a shared worker the
// time limits in LocalWhisperSTT follow the worker's silence, not one task's
// wait (`waitsBehindOtherChannel`). `npm run bench:cohere-sharing` repeats
// the comparison on the machine it is run on.
//
// Main process only (the registry spawns the worker). Nothing here depends on
// the operating system.

import type { Worker } from 'worker_threads';
import {
  acquireSharedWorker,
  sharedWorkerIsRunning,
  __resetSharedWorkerForTests,
  type SharedWorkerFamily,
} from '../nemotron/sharedWorkerRegistry';

/** Set to 1 or true to share one worker between the channels; 0 or false for one worker each. */
export const COHERE_SHARED_WORKER_ENV = 'NATIVELY_COHERE_SHARED_WORKER';

/**
 * Off: every channel has its own worker, as before this option existed.
 * The environment variable overrides it either way, which is how the two
 * arrangements are compared on one build.
 */
const COHERE_SHARED_WORKER_DEFAULT = false;

/** Whether the channels of a Cohere Transcribe model share one worker. */
export function cohereChannelsShareWorker(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env[COHERE_SHARED_WORKER_ENV] ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  return COHERE_SHARED_WORKER_DEFAULT;
}

/**
 * The registry family of one Cohere model. Keyed by model id, so with a
 * different model on each channel (Settings allows it) each model has its own
 * worker instead of the second being refused.
 */
export function cohereSharedWorkerFamily(modelId: string): SharedWorkerFamily {
  return {
    stateKey: `__nativelySharedCohereWorkerV1__:${modelId}`,
    label: 'Cohere Transcribe',
    sessionLayout: 'cohere-transcribe',
    slotLabel: 'sharedWorkerRegistry/cohere',
  };
}

/** Starts the shared worker of `modelId`, or joins it. Same contract as acquireSharedNemotronWorker. */
export function acquireSharedCohereWorker(
  modelId: string,
  channelId: string,
  executionProviders: string[],
  cacheDir: string,
  workerPath: string,
): Promise<{ worker: Worker; channelId: string; release: () => void }> {
  return acquireSharedWorker(cohereSharedWorkerFamily(modelId), modelId, channelId, executionProviders, cacheDir, workerPath);
}

/**
 * True while a shared worker of `modelId` exists, loaded or loading. A channel
 * that starts now joins it and loads nothing, so it needs no free memory of
 * its own.
 */
export function isSharedCohereWorkerRunning(modelId: string): boolean {
  return sharedWorkerIsRunning(cohereSharedWorkerFamily(modelId), modelId);
}

/** Test-only: forget the shared worker of `modelId`. */
export function __resetSharedCohereWorkerForTests(modelId: string): void {
  __resetSharedWorkerForTests(cohereSharedWorkerFamily(modelId));
}
