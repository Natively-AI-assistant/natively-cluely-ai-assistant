// electron/audio/whisper/cohere/sharedWorker.ts
//
// One loaded Cohere Transcribe model for both audio channels, or one for each.
// Nano shares unless the user says otherwise (Evin, 2026-12-29), the 2B model
// only when the user says so: Settings > Audio > Local Models ("One copy for
// both channels", setting `localCohereSharedWorker`).
//
// Without sharing each channel (microphone, system audio) has its own worker
// and its own copy of the model, like Whisper and Parakeet. With sharing, the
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
// Since live passes got shorter (settledSpeech.ts) and waiting threads sleep, the
// two channels hardly wait for one another. Nano in the app's own helper processes,
// Apple M4, 2026-12-29, both sides talking without a pause for 17 s:
//
//                                     own copies before   own copies   one copy
//     memory                          1165 MB             1272 MB      634 MB
//     processor time                  73.9 s              38.3 s       34.3 s
//     last final after speech ends    605 / 339 ms        619 / 351    563 / 353
//
// That is why Nano shares by default. Not measured since then with the 2B model,
// which therefore keeps its default, or on a Windows PC.
//
// Between meetings: the copy warmed at launch, and the copy of every later
// meeting, is kept for a minute after the meeting ends and then given back
// (ModelPreloader.meetingEnded), so an idle app does not hold 0.8 GB (Nano)
// or 1.3 GB (2B). A meeting started inside the minute joins the loaded copy.
//
// Main process only (the registry spawns the worker). Nothing here depends on
// the operating system.

import type { Worker } from 'worker_threads';
import {
  acquireSharedWorker,
  retainSharedWorker,
  sharedWorkerIsRunning,
  __resetSharedWorkerForTests,
  type SharedWorkerFamily,
} from '../nemotron/sharedWorkerRegistry';
import { COHERE_TRANSCRIBE_2_NANO_ID } from './modelFiles';

/** Set to 1 or true to share one worker between the channels; 0 or false for one worker each. */
export const COHERE_SHARED_WORKER_ENV = 'NATIVELY_COHERE_SHARED_WORKER';

/**
 * The models whose channels share one worker while nobody has chosen. The
 * user's choice in Settings replaces it, for every Cohere model, and the
 * environment variable overrides both, which is how the two arrangements are
 * compared on one build.
 */
export const COHERE_SHARED_BY_DEFAULT: readonly string[] = [COHERE_TRANSCRIBE_2_NANO_ID];

/**
 * What the user chose in Settings, or null when nothing has been chosen.
 * Pushed in by the main process (at launch and on every change), so this
 * module reads no settings file and the tests can set it directly.
 *
 * Kept on globalThis, like the shared-worker registry's own state: the build
 * gives several output files their own copy of this module (main.js,
 * audio/LocalWhisperSTT.js, ...), and a module-level variable set through one
 * copy was never seen by the channels, which read another.
 */
const CHOICE_KEY = '__nativelyCohereSharedWorkerChoiceV1__';

function userChoice(): boolean | null {
  const value = (globalThis as unknown as Record<string, unknown>)[CHOICE_KEY];
  return typeof value === 'boolean' ? value : null;
}

/** Records the user's choice from Settings; anything but a boolean forgets it (the default applies). */
export function setCohereSharedWorkerChoice(choice: boolean | null | undefined): void {
  (globalThis as unknown as Record<string, unknown>)[CHOICE_KEY] = typeof choice === 'boolean' ? choice : null;
}

/** The environment variable's verdict, or null when it is unset or not a recognised value. */
export function cohereSharedWorkerEnvOverride(env: Record<string, string | undefined> = process.env): boolean | null {
  const raw = (env[COHERE_SHARED_WORKER_ENV] ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  return null;
}

/**
 * What was decided for every Cohere model: the environment variable if it
 * says, else the user's choice, else null (each model's own default applies).
 */
export function cohereSharedWorkerDecision(
  env: Record<string, string | undefined> = process.env,
  choice: boolean | null = userChoice(),
): boolean | null {
  return cohereSharedWorkerEnvOverride(env) ?? choice;
}

/** Whether the channels of the Cohere Transcribe model `modelId` share one worker. */
export function cohereChannelsShareWorker(
  modelId: string,
  env: Record<string, string | undefined> = process.env,
  choice: boolean | null = userChoice(),
): boolean {
  return cohereSharedWorkerDecision(env, choice) ?? COHERE_SHARED_BY_DEFAULT.includes(modelId);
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

/**
 * Keeps the shared worker of `modelId` loaded after its channels leave, and
 * returns the function that lets it go; null when there is no such worker
 * (nothing is loaded for this). See retainSharedWorker in the registry.
 */
export function retainSharedCohereWorker(modelId: string): (() => void) | null {
  return retainSharedWorker(cohereSharedWorkerFamily(modelId), modelId);
}

/** Test-only: forget the shared worker of `modelId`. */
export function __resetSharedCohereWorkerForTests(modelId: string): void {
  __resetSharedWorkerForTests(cohereSharedWorkerFamily(modelId));
}
