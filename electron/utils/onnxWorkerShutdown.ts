// electron/utils/onnxWorkerShutdown.ts
//
// The ONLY way a worker that may hold an onnxruntime-node session is asked to
// stop.
//
// WHY NOT worker.terminate() (2026-10-14, reproduced on macOS against the real
// worker, both mid-inference and mid-load):
//
//   libc++abi: terminating due to uncaught exception of type Napi::Error
//   -> SIGABRT of the WHOLE app
//
// onnxruntime-node runs InferenceSession.run() and loadModel() synchronously on
// the worker's JS thread (inside a setImmediate callback). terminate() marks
// that isolate as stopping while the native call is still running. When the
// call returns, the binding's next N-API call fails, it tries to raise that as
// a JavaScript exception, raising fails too (the isolate is stopping), and the
// C++ exception escapes a noexcept N-API callback. That is std::terminate —
// not a worker error, a process abort. A 2.9.2 user crash report shows exactly
// this stack (Napi::Error::ThrowAsJavaScriptException -> __cxa_throw ->
// abort) on a WorkerThread.
//
// A grace timer before terminate() does not fix it, it only narrows it: an
// inference or a model load that outlasts the timer is killed the same way.
//
// WHAT THIS DOES INSTEAD: post a `shutdown` message. The worker handles a
// message only when its JS thread is idle — between native calls, never inside
// one — and then exits itself with process.exit(0), which in a worker thread
// stops that thread only. No native frame is on the stack at that point, so
// nothing is left to throw into a stopping isolate.
//
// There is deliberately NO hard-kill fallback. A worker wedged inside native
// code forever keeps its thread until the app quits; terminating it would
// trade that leak for the abort above.
//
// This is the rule for EVERY onnxruntime-node worker in the app — local STT,
// the model downloads, local embeddings, the local reranker and the router
// model — and for the quit path (see the registry below).
//
// Platform note: this is plain worker_threads messaging, identical on macOS
// and Windows. The abort is a property of the N-API binding, not of the OS, so
// the same rule applies on both.

import { Worker } from 'worker_threads';

/** The message a worker script must answer with `process.exit(0)`. */
export const ONNX_WORKER_SHUTDOWN_MESSAGE = Object.freeze({ type: 'shutdown' as const });

/**
 * A worker that dies by itself after its model was ready is started again at the next request. After this many
 * deaths without a result between them it is not: something in it fails every time.
 */
export const MAX_WORKER_DEATHS_IN_A_ROW = 3;

export interface RetirableWorker {
    postMessage(message: unknown): void;
}

/** A worker whose exit can be observed (a real worker_threads Worker). */
export interface ObservableWorker extends RetirableWorker {
    once(event: 'exit', listener: (code: number) => void): unknown;
}

// ── Live-worker registry ────────────────────────────────────────────────────
//
// Every ONNX worker the app spawns is registered here, for two reasons:
//
//  1. QUIT. Process exit stops worker threads the same way terminate() does,
//     so quitting while any of them is inside a native call is the same abort.
//     The quit path asks every live worker to exit and waits (bounded) for
//     them to be gone before the process is allowed to wind down.
//  2. "Has it exited?" has to be answerable after the fact — a worker that is
//     already gone never emits another 'exit', and waiting for one would
//     always run to the timeout.
//
// On globalThis, not at module scope: this file is inlined into every dist
// bundle that imports it (main, the STT class, the RAG providers), and a
// per-bundle Set would hide each bundle's workers from the quit path.
interface WorkerRegistry {
    live: Set<ObservableWorker>;
    exited: WeakSet<object>;
    /** 2026-12-22: what each live worker runs, for crash and freeze reports. */
    kinds?: Map<ObservableWorker, LocalModelKind>;
    listeners?: Set<(kinds: string[], ids: string[]) => void>;
    /** 2026-12-26: which model each live worker runs and how its load went (local_model). */
    loads?: Map<ObservableWorker, LoadState>;
    loadListeners?: Set<(load: LocalModelLoad) => void>;
    /** Model workers without an onnxruntime session (noteOtherModelWorker). */
    others?: Set<ObservableWorker>;
}

/**
 * What a local-model worker runs (diagnostics only: crash annotations, freeze
 * reports and the run summary say which models were loaded). A worker
 * registered without one counts as 'other'.
 */
export type LocalModelKind = 'stt_whisper' | 'stt_nemotron' | 'stt_preload' | 'model_check' | 'embed' | 'rerank' | 'router' | 'decider';

/** What is known of a model when its worker starts (localModelAbout.ts): catalogue words and numbers, never a path. */
export interface LocalModelAbout {
    /** Its id in our own catalogue, or 'custom'. */
    id: string;
    runtime?: 'onnx' | 'gguf' | 'coreml' | 'native';
    precision?: string;
    sizeMb?: number;
    threads?: number;
}

/** One model's load, or its end: 'loaded', 'failed' (never got ready), 'died' (ended by itself after it was ready). */
export interface LocalModelLoad {
    kind: LocalModelKind | 'other';
    about?: LocalModelAbout;
    what: 'loaded' | 'failed' | 'died';
    /** From the worker's start: to ready, to the failure, or how long it ran. */
    ms: number;
    /** A fixed word (loadFailureWord), never the worker's own text. */
    reason?: string;
    exitCode?: number;
}

interface LoadState {
    about?: LocalModelAbout;
    startedAt: number;
    outcome?: 'loaded' | 'failed';
}

function registry(): WorkerRegistry {
    const g = globalThis as unknown as { __nativelyOnnxWorkerRegistryV1__?: WorkerRegistry };
    if (!g.__nativelyOnnxWorkerRegistryV1__) {
        g.__nativelyOnnxWorkerRegistryV1__ = { live: new Set(), exited: new WeakSet() };
    }
    return g.__nativelyOnnxWorkerRegistryV1__;
}

function canObserve(worker: unknown): worker is ObservableWorker {
    return !!worker && typeof (worker as ObservableWorker).once === 'function'
        && typeof (worker as ObservableWorker).postMessage === 'function';
}

/**
 * Windows: opens onnxruntime-node and sharp in the main process when a model
 * thread starts here, and leaves them open.
 *
 * When a thread ends, Node closes the native libraries it opened, and Windows
 * unloads one that nobody else has open. That has never happened to these two:
 * the main process had opened them at every start (the start-up check, the
 * screenshot code). Since 2026-12-25 it does not, so it does now, before the
 * first thread can end.
 *
 * macOS keeps the engine loaded by itself, and must not hold it: once a model
 * thread has run, a main process with onnxruntime-node open aborts when it
 * exits ("mutex lock failed", 134), and ends cleanly without. 30 starts and
 * stops of the app's own three model threads, both ways, 2026-12-25.
 */
export function holdModelLibraries(
    platform: NodeJS.Platform = process.platform,
    open: { [name: string]: () => unknown } = { 'onnxruntime-node': () => require('onnxruntime-node'), sharp: () => require('sharp') },
): void {
    if (platform !== 'win32') return;
    for (const load of Object.values(open)) {
        try { load(); } catch { /* the thread itself says what does not load */ }
    }
}

/**
 * Register a freshly spawned ONNX worker. Returns the same worker, so it wraps
 * the `new Worker(...)` expression. A stand-in with no exit event (unit tests)
 * is returned untouched.
 */
export function trackOnnxWorker<T>(worker: T, kind?: LocalModelKind): T {
    if (worker instanceof Worker) holdModelLibraries();
    if (!canObserve(worker)) return worker;
    const reg = registry();
    if (reg.live.has(worker) || reg.exited.has(worker)) return worker;
    reg.live.add(worker);
    if (kind) (reg.kinds ||= new Map()).set(worker, kind);
    (reg.loads ||= new Map()).set(worker, { startedAt: Date.now() });
    notifyModels(reg);
    watchExit(reg, worker);
    watchLoad(reg, worker);
    return worker;
}

/**
 * Says which model a tracked worker runs: called right after the spawn. For the
 * reports only (local_model, crash and freeze reports, memory).
 */
export function describeLocalModel(worker: unknown, about: LocalModelAbout | undefined): void {
    try {
        const reg = registry();
        const load = reg.loads?.get(worker as ObservableWorker);
        if (!load || !about) return;
        load.about = about;
        notifyModels(reg);
    } catch { /* diagnostics never break a worker */ }
}

/**
 * A model worker that holds no onnxruntime session (llama.cpp): in the reports
 * like the others, but not one the quit path waits for.
 */
export function noteOtherModelWorker(worker: unknown, kind: LocalModelKind, about: LocalModelAbout): void {
    try {
        if (!canObserve(worker)) return;
        const reg = registry();
        if (reg.live.has(worker) || reg.others?.has(worker)) return;
        (reg.others ||= new Set()).add(worker);
        (reg.kinds ||= new Map()).set(worker, kind);
        (reg.loads ||= new Map()).set(worker, { about, startedAt: Date.now() });
        notifyModels(reg);
        watchExit(reg, worker);
        watchLoad(reg, worker);
    } catch { /* diagnostics never break a worker */ }
}

/** Why a load failed, as one fixed word: the text can hold a path. */
export function loadFailureWord(text: unknown): string {
    const s = String(text ?? '');
    if (/alloc|out of memory|memory-pressure|bad_alloc|ENOMEM/i.test(s)) return 'memory';
    if (/gate-refused|slot/i.test(s)) return 'no_free_slot';
    if (/timeout|timed out/i.test(s)) return 'timeout';
    if (/module-missing|native-addon-missing|cannot find (package|module)|dlopen|ERR_DLOPEN|specified module/i.test(s)) return 'runtime_missing';
    if (/protobuf|corrupt|invalid model|unexpected end|deserialize|JSON/i.test(s)) return 'damaged_file';
    if (/model-missing|ENOENT|no such file|not found|doesn't exist|does not exist/i.test(s)) return 'file_missing';
    if (/fetch|network|ENOTFOUND|ECONN|ETIMEDOUT|HTTP|status code/i.test(s)) return 'network';
    if (/opset|not implemented|unsupported|execution provider/i.test(s)) return 'not_supported';
    return 'other';
}

/** What a worker's message says about its load, or null when it says nothing about it. */
function loadOutcome(msg: unknown): { what: 'loaded' | 'failed'; reason?: string } | null {
    const m = msg as { type?: unknown; status?: { type?: unknown; reason?: unknown; message?: unknown }; message?: unknown; error?: unknown } | null;
    if (!m || typeof m !== 'object') return null;
    if (m.type === 'ready' || (m.type === 'status' && m.status?.type === 'ready')) return { what: 'loaded' };
    if (m.type === 'status' && m.status?.type === 'failed') {
        const known = loadFailureWord(m.status.reason);
        return { what: 'failed', reason: known === 'other' ? loadFailureWord(m.status.message) : known };
    }
    if (m.type === 'error') return { what: 'failed', reason: loadFailureWord(m.message ?? m.error) };
    return null;
}

/** Hears the worker until it says how its load went, then lets go of its messages. */
function watchLoad(reg: WorkerRegistry, worker: ObservableWorker): void {
    const w = worker as unknown as { on?: (e: string, fn: (m: unknown) => void) => unknown; off?: (e: string, fn: (m: unknown) => void) => unknown };
    if (typeof w.on !== 'function' || typeof w.off !== 'function') return;
    const hear = (msg: unknown) => {
        const load = reg.loads?.get(worker);
        const said = loadOutcome(msg);
        if (load && !said) return;
        try { w.off?.('message', hear); } catch { /* */ }
        if (!load || !said || load.outcome) return;
        load.outcome = said.what;
        tellLoad(reg, worker, load, said.what, said.reason);
    };
    w.on('message', hear);
}

function tellLoad(reg: WorkerRegistry, worker: ObservableWorker, load: LoadState, what: LocalModelLoad['what'], reason?: string, exitCode?: number): void {
    if (!reg.loadListeners?.size) return;
    const event: LocalModelLoad = {
        kind: reg.kinds?.get(worker) ?? 'other', about: load.about, what, ms: Math.max(0, Date.now() - load.startedAt),
        ...(reason ? { reason } : {}), ...(typeof exitCode === 'number' ? { exitCode } : {}),
    };
    for (const fn of reg.loadListeners) {
        try { fn(event); } catch { /* diagnostics never break a worker */ }
    }
}

/** Hear every local model that loads, fails to, or dies. Returns the unsubscribe. */
export function onLocalModelLoad(listener: (load: LocalModelLoad) => void): () => void {
    const reg = registry();
    (reg.loadListeners ||= new Set()).add(listener);
    return () => { reg.loadListeners?.delete(listener); };
}

/** The models the live workers run, sorted: 'id', or 'id*2' when two workers each hold a copy. */
export function liveLocalModelIds(): string[] {
    const reg = registry();
    const n = new Map<string, number>();
    for (const w of [...reg.live, ...(reg.others ?? [])]) {
        const id = reg.loads?.get(w)?.about?.id;
        if (id) n.set(id, (n.get(id) || 0) + 1);
    }
    return [...n].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, c]) => (c > 1 ? `${id}*${c}` : id));
}

function watchExit(reg: WorkerRegistry, worker: ObservableWorker): void {
    worker.once('exit', (code) => {
        const load = reg.loads?.get(worker);
        // Asked to stop, a worker exits with 0. Anything else ended it.
        if (load && load.outcome !== 'failed' && typeof code === 'number' && code !== 0) {
            tellLoad(reg, worker, load, load.outcome ? 'died' : 'failed', 'process_ended', code);
        }
        reg.live.delete(worker);
        reg.others?.delete(worker);
        reg.exited.add(worker);
        reg.loads?.delete(worker);
        reg.kinds?.delete(worker);
        notifyModels(reg);
    });
}

/**
 * Call after removing a tracked worker's 'exit' listeners: removeAllListeners()
 * takes the registry's own one too. Without it a worker that has since exited
 * stays in the live set: the quit waits its whole bound (15 s) for a worker
 * that is gone, and crash and freeze reports go on naming its model. That was
 * every quit after a meeting that had started on a preloaded model (2026-12-22).
 */
export function keepExitTracked(worker: unknown): void {
    const reg = registry();
    if (canObserve(worker) && reg.live.has(worker)) watchExit(reg, worker);
}

/** The kinds of the live workers, sorted, each once ('other' for unlabelled ones). */
export function liveLocalModelKinds(): string[] {
    const reg = registry();
    const out = new Set<string>();
    for (const w of [...reg.live, ...(reg.others ?? [])]) out.add(reg.kinds?.get(w) ?? 'other');
    return [...out].sort();
}

/** Hear when the live models may have changed: their kinds, and their ids (liveLocalModelIds). Returns the unsubscribe. */
export function onLocalModelsChanged(listener: (kinds: string[], ids: string[]) => void): () => void {
    const reg = registry();
    (reg.listeners ||= new Set()).add(listener);
    return () => { reg.listeners?.delete(listener); };
}

function notifyModels(reg: WorkerRegistry): void {
    if (!reg.listeners?.size) return;
    const kinds = liveLocalModelKinds();
    const ids = liveLocalModelIds();
    for (const fn of reg.listeners) {
        try { fn(kinds, ids); } catch { /* diagnostics never break a worker */ }
    }
}

/** ONNX workers that have been spawned and have not exited. */
export function liveOnnxWorkerCount(): number {
    return registry().live.size;
}

/**
 * Ask a worker to exit at its next idle point. Returns immediately; listen for
 * the worker's own `exit` (code 0) to know it is gone. Safe to call on a worker
 * that has already exited.
 */
export function retireOnnxWorker(worker: RetirableWorker | null | undefined): void {
    if (!worker) return;
    try {
        worker.postMessage(ONNX_WORKER_SHUTDOWN_MESSAGE);
    } catch {
        // The worker is already gone — nothing left to stop.
    }
}

/**
 * retireOnnxWorker(), then wait until the worker has really exited.
 *
 * Resolves true once it is gone, false if it is still alive after `maxWaitMs`
 * (it is inside a long native call, or wedged). It is NOT killed in that case:
 * the caller decides what it may safely do with a worker that still exists.
 * A stand-in whose exit cannot be observed counts as gone.
 */
export function retireOnnxWorkerAndWait(
    worker: RetirableWorker | null | undefined,
    maxWaitMs: number,
): Promise<boolean> {
    if (!worker) return Promise.resolve(true);
    if (!canObserve(worker)) {
        retireOnnxWorker(worker);
        return Promise.resolve(true);
    }
    const reg = registry();
    if (reg.exited.has(worker)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (gone: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(gone);
        };
        const timer = setTimeout(() => finish(false), Math.max(0, maxWaitMs));
        (timer as unknown as { unref?: () => void }).unref?.();
        worker.once('exit', () => {
            reg.live.delete(worker);
            reg.exited.add(worker);
            finish(true);
        });
        retireOnnxWorker(worker);
    });
}

/**
 * Quit path: ask every live ONNX worker to exit and wait for them, at most
 * `maxWaitMs` in total. Never rejects.
 */
export async function retireAllOnnxWorkers(maxWaitMs: number): Promise<{ asked: number; stillAlive: number }> {
    const workers = [...registry().live];
    if (workers.length === 0) return { asked: 0, stillAlive: 0 };
    const gone = await Promise.all(workers.map((w) => retireOnnxWorkerAndWait(w, maxWaitMs).catch(() => false)));
    return { asked: workers.length, stillAlive: gone.filter((g) => !g).length };
}

/** Test-only: forget every tracked worker. */
export function __resetOnnxWorkerRegistryForTests(): void {
    const g = globalThis as unknown as { __nativelyOnnxWorkerRegistryV1__?: WorkerRegistry };
    g.__nativelyOnnxWorkerRegistryV1__ = undefined;
}
