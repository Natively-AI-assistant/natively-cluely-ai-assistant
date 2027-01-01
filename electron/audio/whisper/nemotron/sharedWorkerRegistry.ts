/**
 * Main-process registry that lets TWO LocalWhisperSTT instances (mic +
 * system-audio — the default configuration when localWhisperPerChannelEnabled
 * is off) share ONE Nemotron worker (one loaded model, one set of 3 ONNX
 * sessions) instead of each spawning its own. See
 * .superpowers/sdd/2026-08-10-nemotron-local-stt/dual-channel-fix-brief.md
 * for the full design rationale.
 *
 * Worker-side (whisperWorker.ts) already keeps fully isolated per-channel
 * NemotronEngine instances keyed by channelId — this module's whole job is
 * refcounted LIFECYCLE: deciding when to cold-start a worker, when a second
 * caller can just join the existing one, and when the worker actually dies
 * (only once every channel has released it).
 *
 * Since 2026-12-16 the same lifecycle serves Cohere Transcribe when its two
 * channels share a worker (cohere/sharedWorker.ts). Everything below is
 * written for a `SharedWorkerFamily`: which globalThis key holds the state,
 * which worker init the channel sends, and the name used in logs and errors.
 * Nemotron's family is the default everywhere, its state key and its exports
 * are what they were, and a family never sees another family's worker.
 *
 * State lives on globalThis, NOT at module scope — matching
 * electron/utils/onnxThreadConfig.ts's own established precedent (that
 * file's own comment explains why: this module is inlined into multiple
 * esbuild dist bundles, and a per-bundle copy of this state would let two
 * different bundles each believe they own the one-and-only shared worker).
 */

import { Worker } from 'worker_threads';
import { SPEECH_WORKER, spawnModelWorker } from '../../../utils/modelWorkerHost';
import { acquireOnnxSlotWithin } from '../../../utils/onnxThreadConfig';
import { describeLocalModel, retireOnnxWorker, trackOnnxWorker } from '../../../utils/onnxWorkerShutdown';
import { speechModelAbout } from '../speechModelAbout';

/** One kind of model whose channels share a worker. See the file comment. */
export interface SharedWorkerFamily {
  /** The globalThis key of this family's state. Different keys never share a worker. */
  stateKey: string;
  /** In logs and error text, e.g. "Nemotron". */
  label: string;
  /** The `sessionLayout` of the worker's init message. */
  sessionLayout: string;
  /** Names the ONNX slot acquisition in the gate's own logs. */
  slotLabel: string;
  /** False for a model that opens no ONNX session: its worker takes no slot and waits for none. */
  usesOnnx?: boolean;
}

const NEMOTRON_FAMILY: SharedWorkerFamily = {
  stateKey: '__nativelySharedNemotronWorkerV1__',
  label: 'Nemotron',
  sessionLayout: 'nemotron-rnnt',
  slotLabel: 'sharedWorkerRegistry/nemotron',
};

interface PendingReady {
  resolve: () => void;
  reject: (e: Error) => void;
}

interface SharedNemotronWorkerState {
  worker: Worker | null;
  modelId: string | null;
  refCount: number;
  slotRelease: (() => void) | null;
  pendingReady: Map<string, PendingReady>;
  // Serializes acquireSharedNemotronWorker's cold-start-vs-join decision (see
  // that function's own doc comment). Lives on globalThis alongside the rest
  // of this state — NOT as a standalone module-scope `let` — for the exact
  // reason this file's top-of-file comment already gives for `worker`/
  // `refCount`/etc: esbuild inlines this module into multiple dist bundles,
  // and a per-bundle copy of a plain module-scope lock would let two
  // different bundles each believe they hold (or don't hold) the same lock.
  acquireLock: Promise<void>;
}

function getState(family: SharedWorkerFamily = NEMOTRON_FAMILY): SharedNemotronWorkerState {
  const g = globalThis as unknown as Record<string, SharedNemotronWorkerState | undefined>;
  const key = family.stateKey;
  if (!g[key]) {
    g[key] = {
      worker: null,
      modelId: null,
      refCount: 0,
      slotRelease: null,
      pendingReady: new Map(),
      acquireLock: Promise.resolve(),
    };
  }
  // Defensive: a state object created by an older bundle generation (before
  // this field existed) would otherwise leave `acquireLock` undefined here —
  // the same multi-bundle skew the doc comment above exists to survive.
  const state = g[key]!;
  if (!state.acquireLock) {
    state.acquireLock = Promise.resolve();
  }
  return state;
}

/**
 * Unconditional reset — used both by the "last channel released, worker
 * intentionally terminated" path and the "worker crashed unexpectedly" path.
 * Rejects any still-pending ready waiters (a channel that was mid-join when
 * the worker died must see a real rejection, not hang forever) so every
 * caller currently inside `acquireSharedNemotronWorker` for this worker
 * generation gets unblocked.
 */
function resetState(state: SharedNemotronWorkerState, family: SharedWorkerFamily = NEMOTRON_FAMILY): void {
  state.worker = null;
  state.modelId = null;
  state.refCount = 0;
  state.slotRelease = null;
  for (const pending of state.pendingReady.values()) {
    pending.reject(new Error(`Shared ${family.label} worker died before this channel became ready`));
  }
  state.pendingReady.clear();
}

function attachRegistryListeners(state: SharedNemotronWorkerState, worker: Worker, family: SharedWorkerFamily): void {
  worker.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object' || !msg.channelId) return;
    if (msg.type === 'ready') {
      const pending = state.pendingReady.get(msg.channelId);
      if (pending) {
        state.pendingReady.delete(msg.channelId);
        pending.resolve();
      }
    } else if (msg.type === 'error') {
      // Only treat this as an init-time failure if some channel is actually
      // still waiting on it — a post-ready transcribe/setLanguage error also
      // carries channelId (see whisperWorker.ts) but must NOT be treated as
      // an init rejection; LocalWhisperSTT's own per-channel message
      // listener (attached after acquireSharedNemotronWorker resolves)
      // handles those via the normal 'error' postMessage path.
      const pending = state.pendingReady.get(msg.channelId);
      if (pending) {
        state.pendingReady.delete(msg.channelId);
        pending.reject(new Error(msg.message ?? `${family.label} worker init failed`));
      }
    }
  });

  // Unexpected crash (not `release()`-initiated — that path resets state
  // itself, synchronously, BEFORE calling worker.terminate(), so this
  // listener's `state.worker !== worker` guard correctly no-ops for an
  // expected shutdown and only runs the full reset for a genuine surprise).
  // Every LocalWhisperSTT instance sharing this worker has its OWN 'error'/
  // 'exit' listener attached directly on this same worker object (Node's
  // EventEmitter supports multiple listeners on one event natively) — those
  // are what actually surface a real, visible error to each channel's own
  // consumer. This listener's only job is resetting the REGISTRY's internal
  // bookkeeping so the NEXT acquireSharedNemotronWorker call cold-starts
  // fresh instead of reusing a dead reference.
  worker.on('error', () => {
    if (state.worker !== worker) return;
    const slotRelease = state.slotRelease;
    resetState(state, family);
    if (slotRelease) slotRelease();
  });

  worker.on('exit', () => {
    if (state.worker !== worker) return;
    const slotRelease = state.slotRelease;
    resetState(state, family);
    if (slotRelease) slotRelease();
  });
}

// Serializes the "decide cold-start vs. join, and if cold-starting, acquire
// the ONNX slot + spawn the worker" critical section across concurrent
// acquireSharedNemotronWorker calls. Without this, two channels starting
// back-to-back (the realistic case — main.ts constructs both LocalWhisperSTT
// instances at meeting start) could BOTH observe `state.worker === null` and
// BOTH attempt a cold start: the second cold start's acquireOnnxSlot('high',
// 3) call would then race the first's exclusive-mode acquisition and either
// wrongly block for up to 15s then throw, or (worse) succeed and load a
// second, fully redundant set of 3 ONNX sessions — exactly what this whole
// change exists to prevent. Only the fast decide+spawn step is serialized;
// the slow part (waiting for THIS channel's own real `ready`) happens
// OUTSIDE the lock, so a joining channel B is not forced to wait behind
// channel A's entire model load — see the brief's explicit note that a
// joining channel's wait "must wait for the REAL ready event for THIS
// channelId, not just 'the worker object exists'".
//
// Lives on getState().acquireLock (globalThis), not a module-scope `let` —
// see SharedNemotronWorkerState's own doc comment on the field. Deliberately
// NOT reset by resetState(): resetState() can run from the registry's own
// 'error'/'exit' listeners WHILE another acquireSharedNemotronWorker call is
// still inside this critical section (hasn't reached `releaseTurn()` yet —
// e.g. a crash racing a concurrent join). Resetting the lock there would let
// the next caller chain off a fresh resolved promise and enter the critical
// section concurrently with the in-flight one, reintroducing the exact
// double-cold-start race this lock exists to prevent. Only
// __resetSharedNemotronWorkerForTests() (an explicit, test-only, between-
// tests reset) touches it.
/**
 * Acquires (cold-starting if necessary) or joins the shared Nemotron worker
 * for `modelId`, registers `channelId` on it, and resolves once THAT
 * channel's own `ready` has actually arrived (not merely once the worker
 * object exists). Returns a `release()` the caller MUST call exactly once
 * when it's done with this channel (typically from
 * LocalWhisperSTT.beginWorkerTermination).
 */
export function acquireSharedNemotronWorker(
  modelId: string,
  channelId: string,
  executionProviders: string[],
  cacheDir: string,
  workerPath: string,
): Promise<{ worker: Worker; channelId: string; release: () => void }> {
  return acquireSharedWorker(NEMOTRON_FAMILY, modelId, channelId, executionProviders, cacheDir, workerPath);
}

/** True while `family` has a worker, loaded or still loading. A channel that starts now joins it. */
export function sharedWorkerIsRunning(family: SharedWorkerFamily, modelId: string): boolean {
  const state = getState(family);
  return state.worker !== null && state.modelId === modelId;
}

/**
 * acquireSharedNemotronWorker for any family: the same cold-start-or-join,
 * the same wait for this channel's own `ready`, the same `release()`.
 */
export async function acquireSharedWorker(
  family: SharedWorkerFamily,
  modelId: string,
  channelId: string,
  executionProviders: string[],
  cacheDir: string,
  workerPath: string,
): Promise<{ worker: Worker; channelId: string; release: () => void }> {
  const state = getState(family);

  let capturedWorker!: Worker;
  const myTurn = state.acquireLock;
  let releaseTurn!: () => void;
  state.acquireLock = myTurn.then(() => new Promise<void>((resolve) => { releaseTurn = resolve; }));
  await myTurn;
  try {
    if (state.worker && state.modelId !== modelId) {
      throw new Error(
        `[sharedWorkerRegistry] A shared ${family.label} worker is already running model "${state.modelId}" — ` +
        `cannot also load "${modelId}". Only one ${family.label} model is supported concurrently.`,
      );
    }
    if (state.worker) {
      // Joining an existing (possibly still-loading) worker.
      capturedWorker = state.worker;
      state.refCount++;
      console.log(`[sharedWorkerRegistry] channel "${channelId}" JOINED existing worker (refCount=${state.refCount})`);
    } else {
      console.log(`[sharedWorkerRegistry] channel "${channelId}" COLD START${family.usesOnnx === false ? '' : ' — awaiting ONNX slot (weight 1, 20s deadline)'}...`);
      const slotWaitStartedAt = Date.now();
      // Cold start — this registry owns the ONE ONNX slot acquisition for
      // Nemotron; LocalWhisperSTT no longer calls acquireOnnxSlot directly
      // for it.
      //
      // WEIGHT 1, NOT 3 (2026-08-14 code review, two CONFIRMED production
      // deadlocks). An earlier round weighted this acquisition 3 (one unit
      // per ONNX session the engine opens). Against the default cap of 2
      // that forces the semaphore's exclusive mode — admitted only when the
      // gate is COMPLETELY idle, held for the entire meeting — which breaks
      // coexistence in BOTH directions: (a) if any weight-1 consumer
      // (LocalEmbeddingProvider / LocalReranker, each of
      // which holds its slot for its worker's whole lifetime) is loaded
      // first, this acquisition can never be admitted — it times out after
      // 15s and Nemotron STT fails to start for the whole meeting; (b) if
      // Nemotron wins the gate first (3 > cap 2), every later weight-1
      // acquisition waits with NO deadline — embeddings, reranking, and
      // intent classification silently hang until the meeting ends.
      //
      // The gate's actual historical unit is WORKERS, not sessions: every
      // other consumer acquires exactly one slot per worker regardless of
      // what that worker loads (the transformers.js path loads encoder +
      // decoder sessions per model under one slot too). This shared worker
      // is ONE worker — dual-channel means both audio channels share these
      // same 3 sessions, which all run with getBoundedOnnxSessionOptions()
      // (intra/inter-op threads pinned to 1, CPU memory arena DISABLED — the
      // arena growth being the documented mechanism of the original crash
      // reports the gate exists to prevent). Weight 1 restores the same
      // coexistence contract the pre-Nemotron catalog always had: local STT
      // plus one background ONNX consumer, capped at 2 workers.
      // Bounded (2026-09-11): the local embedding + reranker workers hold the
      // whole default gate for the app lifetime, so an unbounded wait here was
      // a silent dead channel with no log. The rejection propagates to
      // LocalWhisperSTT.start()'s spawnWorker catch, which tears the instance
      // down and emits 'error'.
      const slotRelease = family.usesOnnx === false ? null : await acquireOnnxSlotWithin('high', 1, 20_000, family.slotLabel);
      console.log(`[sharedWorkerRegistry] ${slotRelease ? `ONNX slot acquired after ${Date.now() - slotWaitStartedAt}ms` : 'no ONNX slot needed'} — spawning worker for ${modelId}`);
      // Own utility process where that works (utils/modelWorkerHost.ts).
      capturedWorker = trackOnnxWorker(spawnModelWorker(workerPath, SPEECH_WORKER), 'stt_nemotron');
      describeLocalModel(capturedWorker, speechModelAbout(modelId));
      state.worker = capturedWorker;
      state.modelId = modelId;
      state.refCount = 1;
      state.slotRelease = slotRelease;
      attachRegistryListeners(state, capturedWorker, family);
    }
  } finally {
    releaseTurn();
  }

  const readyPromise = new Promise<void>((resolve, reject) => {
    state.pendingReady.set(channelId, { resolve, reject });
  });

  capturedWorker.postMessage({
    type: 'init',
    sessionLayout: family.sessionLayout,
    modelId,
    cacheDir,
    executionProviders,
    channelId,
  });

  try {
    await readyPromise;
  } catch (err) {
    // This channel never actually joined — undo its refCount contribution.
    // Guarded by `state.worker === capturedWorker`: if the worker already
    // crashed (attachRegistryListeners' own error/exit handler already reset
    // state and released the slot), there's nothing left here to undo.
    if (state.worker === capturedWorker) {
      state.refCount = Math.max(0, state.refCount - 1);
      if (state.refCount === 0) {
        const slotRelease = state.slotRelease;
        resetState(state, family);
        // Asked to exit, never terminated: an init that failed for THIS
        // channel says nothing about whether the worker thread is idle — it
        // can still be inside a native session load for the first channel.
        retireOnnxWorker(capturedWorker);
        if (slotRelease) slotRelease();
      }
    }
    throw err instanceof Error ? err : new Error(String(err));
  }

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    releaseChannel(state, capturedWorker, channelId, family);
  };

  return { worker: capturedWorker, channelId, release };
}

/**
 * Keeps `family`'s worker for `modelId` alive without opening a channel on
 * it: one more count, taken at once, and the function that gives it back.
 * null when no such worker exists; nothing is started.
 *
 * For a caller that wants a loaded model to outlive the channels using it
 * (the preloader, for a minute after a meeting). acquireSharedWorker() is the
 * wrong tool for that: it waits its turn first, the channels can leave in the
 * meantime, and it then starts a new worker and loads the model again. This
 * cannot: it either counts on the worker that is there or does nothing.
 *
 * The worker keeps its loaded sessions with no channel open (closeChannel in
 * whisperWorker.ts only forgets the channel), so the next channel joins a
 * loaded model. Giving the hold back ends the worker when it was the last.
 */
export function retainSharedWorker(family: SharedWorkerFamily, modelId: string): (() => void) | null {
  const state = getState(family);
  const capturedWorker = state.worker;
  if (!capturedWorker || state.modelId !== modelId) return null;
  state.refCount++;
  console.log(`[sharedWorkerRegistry] ${family.label} worker retained with no channel (refCount=${state.refCount})`);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseChannel(state, capturedWorker, null, family);
  };
}

function releaseChannel(state: SharedNemotronWorkerState, capturedWorker: Worker, channelId: string | null, family: SharedWorkerFamily): void {
  if (state.worker !== capturedWorker) {
    // The shared worker has already been reset/replaced — either it crashed
    // (attachRegistryListeners already reset state) or an entirely new
    // worker generation has since been cold-started. Either way, this
    // release refers to a generation that's already gone; nothing to
    // decrement or tear down.
    return;
  }
  state.refCount = Math.max(0, state.refCount - 1);
  // A hold from retainSharedWorker() opened no channel, so it has none to close.
  if (channelId !== null) {
    try {
      capturedWorker.postMessage({ type: 'closeChannel', channelId });
    } catch {
      /* worker may already be gone */
    }
  }
  if (state.refCount > 0) return;
  // Last channel — tear the whole worker down.
  const slotRelease = state.slotRelease;
  resetState(state, family);
  // COOPERATIVE STOP, never terminate() — see utils/onnxWorkerShutdown.ts.
  //
  // This first called terminate() synchronously, on the reasoning that
  // release() "decides synchronously whether the underlying worker actually
  // terminates ... there's nothing to defer". There is: the worker thread may
  // be *inside* a native onnxruntime run(). Killing it there aborts the whole
  // process — `libc++abi: terminating due to uncaught exception of type
  // Napi::Error` -> SIGABRT, reproduced on 2026-08-17 by ending a meeting
  // while the first transcribe was still running.
  //
  // It then waited five seconds before terminating. That narrowed the window
  // without closing it: Nemotron's first dispatch after a cold load is seconds
  // of inference on a banked backlog (observed 4080ms of mic audio, 5670ms of
  // system), stop() does not wait for a streaming task in flight, and a run
  // that outlasted the timer died exactly the same way (re-reproduced
  // 2026-10-14, mid-run and mid-load).
  //
  // The worker is now asked to exit, and does so at its next idle point —
  // after the native call it is in, whatever that takes.
  retireOnnxWorker(capturedWorker);
  // Slot is freed immediately, not when the worker has actually gone — same
  // ordering as the non-Nemotron path. Holding it until exit would starve a
  // rapid meeting restart against the gate's default cap of 2.
  if (slotRelease) slotRelease();
}

/**
 * Test-only: reset the registry so a test can re-exercise acquisition from
 * scratch. Not exported in the main barrel — only for the test suite.
 */
export function __resetSharedNemotronWorkerForTests(): void {
  __resetSharedWorkerForTests(NEMOTRON_FAMILY);
}

/** Test-only, for any family. See __resetSharedNemotronWorkerForTests. */
export function __resetSharedWorkerForTests(family: SharedWorkerFamily): void {
  const state = getState(family);
  resetState(state, family);
  // NOT done by resetState() itself — see acquireLock's own doc comment
  // above (a concurrent in-flight acquire must not have its lock reset out
  // from under it). This test-only helper runs strictly BETWEEN tests, with
  // no acquire in flight, so resetting it here is safe.
  state.acquireLock = Promise.resolve();
}
