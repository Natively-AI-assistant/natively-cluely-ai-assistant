/**
 * Local speech models in their own process (Evin 2026-12-22: "move models out").
 *
 * A native fault in onnxruntime or a model session (an abort, a bad memory
 * read) inside a worker_threads thread ends the whole app: the meeting window
 * vanishes mid-call and nothing after it is saved. In an Electron utility
 * process the same fault ends only that process. The main process sees an
 * 'exit' with the code, the channel's existing handling says so
 * (LocalWhisperSTT's exit handler: "the local STT engine stopped
 * unexpectedly"), and the crash report reads the dump
 * (diagnostics/crashReports.ts).
 *
 * ProcessWorker gives a utility process the part of the worker_threads Worker
 * API its callers use (postMessage, on / once / off / removeAllListeners,
 * terminate), so LocalWhisperSTT, ModelPreloader, the shared-worker registry
 * and the download service keep their code. The differences, measured with
 * Electron 43 on macOS on 2026-12-22, and how each is bridged:
 *
 *   - A message posted before the child listens is DROPPED. The worker posts
 *     { type: 'hello' } once it listens (utils/workerHostPort.ts), and messages
 *     wait here until then.
 *   - A transfer list may hold only MessagePorts: an ArrayBuffer in it throws
 *     "Port at index 0 is not a valid port". The list is left out and the audio
 *     is copied (16 kHz float audio: 64 kB a second).
 *   - kill() reports exit code 0. A crash reports the signal on macOS (11
 *     SIGSEGV, 6 SIGABRT, 9 SIGKILL from outside) and the NTSTATUS on Windows.
 *     terminate() reports 1, as worker_threads does, so a requested stop is
 *     read neither as a clean exit nor as a crash.
 *   - An uncaught exception ends the process with code 1 and prints the stack
 *     on stderr; there is no 'error' event. The stderr tail gives the Error
 *     worker_threads would have emitted (to listeners only: an 'error' with no
 *     listener throws in the main process).
 *   - The child's console is not the main process's console. Its output is
 *     piped here and written to the app log line by line. A worker thread's
 *     output never reached natively_debug.log at all.
 *   - Stopping. The callers stop a worker cooperatively, with a 'shutdown'
 *     message it answers with process.exit(0) (utils/onnxWorkerShutdown.ts):
 *     in a thread that ends the thread. In a process it runs the process's
 *     exit, and onnxruntime aborts there ("libc++abi: terminating ... mutex
 *     lock failed"): every stop after a model loaded wrote a crash dump and
 *     child-process-gone said 'crashed' (4 of 4, Moonshine Tiny, 2026-12-22).
 *     So a 'shutdown' to a process is a kill() here, which skips that teardown
 *     (SIGTERM on macOS, TerminateProcess on Windows) and left no dump and no
 *     child-process-gone (4 of 4). It is reported as exit 0, the clean stop
 *     the caller asked for. Killing mid-call is harmless in a process: only
 *     the model's process ends, never the app.
 *
 * Falling back: a process that cannot be started, or that exits before its
 * hello (a security product blocking the helper, a missing file), is replaced
 * by a worker thread that gets the same messages, and the rest of the run uses
 * threads. A process that dies AFTER its hello hit a real fault: it is
 * reported and never retried in a thread, where the same fault would end the
 * app. NATIVELY_MODEL_WORKER=thread or =process overrides the choice.
 *
 * Same code on macOS and Windows. `fork` and `thread` are injected in tests.
 */
import { EventEmitter } from 'events';
import path from 'path';
import { Worker } from 'worker_threads';
import { holdModelLibraries } from './onnxWorkerShutdown';
import { MODEL_UNUSED_MS } from './workerMemory';

/** 'thread' keeps every local model in a worker thread; 'process' asks for a utility process. */
export const MODEL_WORKER_ENV = 'NATIVELY_MODEL_WORKER';

export interface ModelWorkerService {
    /** The utility process's name (Electron serviceName; shown with child-process-gone). */
    serviceName: string;
    /** The tag on every log line the process writes. */
    logTag: string;
}

/** The local speech-to-text worker (audio/whisper/whisperWorker.ts). */
export const SPEECH_WORKER: ModelWorkerService = Object.freeze({ serviceName: 'Natively Speech', logTag: 'speech' });

/** The bundled search model and the reranker (rag/providers/localEmbeddingWorker.ts, rag/localRerankerWorker.ts), a process each. */
export const SEARCH_WORKER: ModelWorkerService = Object.freeze({ serviceName: 'Natively Search', logTag: 'search' });

const helperStarts = new Map<string, number>();

/** When the last helper process of this name was started, for the report of its crash (child_gone lived_sec). */
export function helperStartedAt(serviceName: unknown): number | undefined {
    return typeof serviceName === 'string' ? helperStarts.get(serviceName) : undefined;
}

const STDERR_TAIL_CHARS = 8 * 1024;
const MAX_PARTIAL_LINE_CHARS = 64 * 1024;
/** How long an exit waits for the rest of stderr (the stack of an uncaught exception). */
const STDERR_DRAIN_MS = 200;

export interface UtilityChildLike {
    readonly pid?: number;
    readonly stdout?: NodeJS.ReadableStream | null;
    readonly stderr?: NodeJS.ReadableStream | null;
    postMessage(message: unknown): void;
    kill(): boolean;
    on(event: 'message', listener: (message: any) => void): unknown;
    on(event: 'exit', listener: (code: number) => void): unknown;
    on(event: 'error', listener: (type: string, location: string) => void): unknown;
}

export interface ForkOptions {
    serviceName: string;
    stdio: 'pipe';
    env?: NodeJS.ProcessEnv;
}

export type ForkFn = (script: string, options: ForkOptions) => UtilityChildLike;

/** The part of a worker_threads Worker the fallback needs. */
export interface ThreadLike {
    postMessage(message: unknown, transfer?: readonly any[]): void;
    terminate(): Promise<number>;
    on(event: 'message', listener: (message: any) => void): unknown;
    on(event: 'error', listener: (error: Error) => void): unknown;
    on(event: 'exit', listener: (code: number) => void): unknown;
}

export type ThreadFn = (script: string, env?: NodeJS.ProcessEnv) => ThreadLike;
export type LogFn = (level: 'log' | 'warn', line: string) => void;

export interface ModelWorkerOptions extends ModelWorkerService {
    /** Environment for the worker (the download worker passes the system proxy). */
    env?: NodeJS.ProcessEnv;
    fork?: ForkFn | null;
    thread?: ThreadFn;
    log?: LogFn;
    /** For the exit description; defaults to process.platform. */
    platform?: NodeJS.Platform;
}

export type ModelWorkerHostKind = 'process' | 'thread';

interface HostState {
    /** Why utility processes were given up for this run; null while they work. */
    processBroken: string | null;
    /** Whether a meeting runs now (ModelRest). */
    meetingRuns?: () => boolean;
    /** What brings back each model that rests. */
    resting?: Set<() => void>;
}

/** On globalThis: the build gives several bundles their own copy of this module. */
function hostState(): HostState {
    const g = globalThis as unknown as { __nativelyModelWorkerHostV1__?: HostState };
    if (!g.__nativelyModelWorkerHostV1__) g.__nativelyModelWorkerHostV1__ = { processBroken: null };
    return g.__nativelyModelWorkerHostV1__;
}

/** Why this run gave up on utility processes, or null. */
export function modelWorkerProcessBroken(): string | null {
    return hostState().processBroken;
}

export function chooseModelWorkerHost(
    env: NodeJS.ProcessEnv,
    canFork: boolean,
    broken: string | null,
): ModelWorkerHostKind {
    const forced = String(env[MODEL_WORKER_ENV] ?? '').trim().toLowerCase();
    if (forced === 'thread' || !canFork) return 'thread';
    if (forced === 'process') return 'process';
    return broken ? 'thread' : 'process';
}

/**
 * utilityProcess.fork from an `electron` module, or null when there is none to
 * use right now. Outside the Electron main process (worker threads,
 * ELECTRON_RUN_AS_NODE tests) `electron` is the npm package's path string.
 * Before app 'ready' Electron refuses to fork: that one worker is a thread,
 * and processes stay allowed for the rest of the run.
 */
export function forkFromElectron(electron: unknown): ForkFn | null {
    if (!electron || typeof electron !== 'object') return null;
    const e = electron as {
        utilityProcess?: { fork?: (s: string, a: string[], o: ForkOptions) => UtilityChildLike };
        app?: { isReady?: () => boolean };
    };
    const up = e.utilityProcess;
    const fork = up?.fork;
    if (typeof fork !== 'function') return null;
    if (typeof e.app?.isReady === 'function' && !e.app.isReady()) return null;
    return (script, options) => fork.call(up, script, [], options);
}

function defaultFork(): ForkFn | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return forkFromElectron(require('electron'));
    } catch {
        return null;
    }
}

const defaultThread: ThreadFn = (script, env) => {
    holdModelLibraries();
    return env ? new Worker(script, { env }) : new Worker(script);
};

const defaultLog: LogFn = (level, line) => {
    if (level === 'warn') console.warn(line);
    else console.log(line);
};

function markProcessBroken(reason: string, service: ModelWorkerService, log: LogFn): void {
    const state = hostState();
    if (state.processBroken) return;
    state.processBroken = `${service.serviceName} ${reason}`;
    log('warn', `[ModelWorker] ${service.serviceName} ${reason}: local models run in worker threads for the rest of this run`);
}

/**
 * The Error an uncaught exception printed before the process ended, or null.
 * Node writes the source line, a caret, the error and its stack, then
 * "Node.js vNN" as the last line.
 */
export function uncaughtErrorFrom(stderrTail: string): Error | null {
    const end = stderrTail.lastIndexOf('Node.js v');
    if (end < 0) return null;
    const lines = stderrTail.slice(0, end).split(/\r?\n/);
    for (const raw of lines) {
        const line = raw.trim();
        if (/^(?:Uncaught\s+)?[A-Za-z]*(?:Error|Exception)\b/.test(line)) return new Error(line.replace(/^Uncaught\s+/, ''));
    }
    return new Error('uncaught exception in the worker (its output is in the log)');
}

const CRASH_SIGNALS: Record<number, string> = { 4: 'SIGILL', 5: 'SIGTRAP', 6: 'SIGABRT', 8: 'SIGFPE', 9: 'SIGKILL', 10: 'SIGBUS', 11: 'SIGSEGV', 15: 'SIGTERM' };

/** "code 11 (SIGSEGV)" on macOS, "code 0xC0000005" on Windows, plain otherwise. */
export function describeExitCode(code: number, platform: NodeJS.Platform): string {
    if (platform === 'win32' && (code < 0 || code > 0xFFFF)) return `code 0x${(code >>> 0).toString(16).toUpperCase()}`;
    if (platform === 'darwin' && CRASH_SIGNALS[code]) return `code ${code} (${CRASH_SIGNALS[code]})`;
    return `code ${code}`;
}

function lineSink(level: 'log' | 'warn', tag: string, log: LogFn): { push(chunk: string): void; flush(): void } {
    let partial = '';
    const emit = (line: string) => {
        const text = line.replace(/\r$/, '');
        if (text.trim()) log(level, `[${tag}] ${text}`);
    };
    return {
        push(chunk) {
            partial += chunk;
            let at: number;
            while ((at = partial.indexOf('\n')) >= 0) {
                emit(partial.slice(0, at));
                partial = partial.slice(at + 1);
            }
            if (partial.length > MAX_PARTIAL_LINE_CHARS) { emit(partial); partial = ''; }
        },
        flush() { emit(partial); partial = ''; },
    };
}

function isShutdown(message: unknown): boolean {
    return !!message && typeof message === 'object' && (message as { type?: unknown }).type === 'shutdown';
}

function asError(e: unknown): Error {
    return e instanceof Error ? e : new Error(String(e));
}

interface ResolvedOptions extends ModelWorkerOptions {
    fork: ForkFn;
    thread: ThreadFn;
    log: LogFn;
    platform: NodeJS.Platform;
}

/** A utility process that behaves like the worker_threads Worker its callers expect. */
export class ProcessWorker extends EventEmitter {
    private child: UtilityChildLike | null;
    private thread: ThreadLike | null = null;
    private ready = false;
    private gone = false;
    private queue: unknown[] = [];
    private stopAsked = false;
    private terminated = false;
    private exitCode: number | null = null;
    private stderrTail = '';
    private stderrEnded = false;
    private readonly out: ReturnType<typeof lineSink>;
    private readonly err: ReturnType<typeof lineSink>;

    constructor(private readonly script: string, private readonly opts: ResolvedOptions) {
        super();
        this.out = lineSink('log', opts.logTag, opts.log);
        this.err = lineSink('warn', opts.logTag, opts.log);
        helperStarts.set(opts.serviceName, Date.now());
        const child = opts.fork(script, {
            serviceName: opts.serviceName,
            stdio: 'pipe',
            ...(opts.env ? { env: opts.env } : {}),
        });
        this.child = child;
        child.stdout?.on('data', (chunk: unknown) => this.out.push(String(chunk)));
        if (child.stderr) {
            child.stderr.on('data', (chunk: unknown) => {
                const text = String(chunk);
                this.err.push(text);
                this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_CHARS);
            });
            child.stderr.on('end', () => { this.stderrEnded = true; });
            child.stderr.on('close', () => { this.stderrEnded = true; });
        } else {
            this.stderrEnded = true;
        }
        child.on('message', (message: any) => this.onChildMessage(child, message));
        child.on('exit', (code: number) => this.onChildExit(child, code));
        child.on('error', (type: string, location: string) => {
            this.emitError(new Error(`${opts.serviceName} process fatal error (${type} at ${location})`));
        });
    }

    /** 'process' until a fallback hands the work to a thread. */
    get host(): ModelWorkerHostKind {
        return this.thread ? 'thread' : 'process';
    }

    postMessage(message: unknown, transfer?: readonly any[]): void {
        if (this.thread) {
            if (isShutdown(message)) this.stopAsked = true;
            this.thread.postMessage(message, transfer);
            return;
        }
        if (this.gone || !this.child) return; // worker_threads drops it too
        if (isShutdown(message)) {
            // The process's own exit aborts in onnxruntime (see the header): end it here.
            this.stopAsked = true;
            this.queue = [];
            try { this.child.kill(); } catch { /* already gone: its exit is on the way */ }
            return;
        }
        if (!this.ready) { this.queue.push(message); return; }
        this.child.postMessage(message);
    }

    terminate(): Promise<number> {
        if (this.thread) return this.thread.terminate();
        if (this.gone) return Promise.resolve(this.exitCode ?? 1);
        this.terminated = true;
        return new Promise<number>((resolve) => {
            this.once('exit', (code: number) => resolve(code));
            try { this.child?.kill(); } catch { /* already gone: its exit is on the way */ }
        });
    }

    /** worker_threads API: nothing to keep alive here (the main process does not exit on an empty loop). */
    ref(): void { /* nothing */ }
    unref(): void { /* nothing */ }

    private onChildMessage(child: UtilityChildLike, message: any): void {
        if (child !== this.child) return;
        if (!this.ready && message && message.type === 'hello') {
            this.ready = true;
            this.opts.log('log', `[ModelWorker] ${this.opts.serviceName}: ${path.basename(this.script)} runs in its own process${child.pid ? ` (pid ${child.pid})` : ''}`);
            const queued = this.queue;
            this.queue = [];
            for (const m of queued) child.postMessage(m);
            return;
        }
        this.emit('message', message);
    }

    private onChildExit(child: UtilityChildLike, code: number): void {
        if (child !== this.child || this.gone) return;
        if (!this.ready && !this.terminated && !this.stopAsked) {
            this.err.flush();
            this.fallBackToThread(`process exited before it was ready (${describeExitCode(code, this.opts.platform)})`);
            return;
        }
        this.afterStderr(() => this.finish(code));
    }

    /** The stack of an uncaught exception can arrive just after the exit. */
    private afterStderr(then: () => void): void {
        if (this.stderrEnded || !this.child?.stderr) { then(); return; }
        let done = false;
        const go = () => { if (!done) { done = true; clearTimeout(timer); then(); } };
        const timer = setTimeout(go, STDERR_DRAIN_MS);
        (timer as unknown as { unref?: () => void }).unref?.();
        this.child.stderr.once('end', go);
        this.child.stderr.once('close', go);
    }

    private finish(code: number): void {
        if (this.gone) return;
        this.gone = true;
        this.queue = [];
        this.out.flush();
        this.err.flush();
        const unasked = !this.terminated && !this.stopAsked;
        if (unasked && code !== 0) {
            this.opts.log('warn', `[ModelWorker] ${this.opts.serviceName} process ended: ${describeExitCode(code, this.opts.platform)}`);
            const err = uncaughtErrorFrom(this.stderrTail);
            if (err) this.emitError(err);
        }
        // terminate(): 1, as worker_threads. A 'shutdown' we turned into a kill: 0, the
        // clean stop the caller asked for, whatever code the platform gives a kill.
        this.exitCode = this.terminated ? 1 : this.stopAsked ? 0 : code;
        this.emit('exit', this.exitCode);
    }

    private fallBackToThread(reason: string): void {
        markProcessBroken(reason, this.opts, this.opts.log);
        this.child = null;
        let thread: ThreadLike;
        try {
            thread = this.opts.thread(this.script, this.opts.env);
        } catch (e) {
            this.gone = true;
            this.queue = [];
            this.emitError(asError(e));
            this.exitCode = 1;
            this.emit('exit', 1);
            return;
        }
        this.thread = thread;
        thread.on('message', (message: any) => this.emit('message', message));
        thread.on('error', (error: Error) => this.emitError(error));
        thread.on('exit', (code: number) => {
            this.gone = true;
            this.exitCode = code;
            this.emit('exit', code);
        });
        const queued = this.queue;
        this.queue = [];
        for (const m of queued) thread.postMessage(m);
    }

    private emitError(error: Error): void {
        if (this.listenerCount('error') > 0) this.emit('error', error);
        else this.opts.log('warn', `[ModelWorker] ${this.opts.serviceName}: ${error.message}`);
    }
}

/**
 * Start a local-model worker script: in a utility process when this is the
 * Electron main process and processes work here, else in a worker thread. The
 * result is typed as a Worker; a ProcessWorker supports the members the
 * callers use (see the header).
 */
export function spawnModelWorker(script: string, opts: ModelWorkerOptions): Worker {
    const fork = opts.fork === undefined ? defaultFork() : opts.fork;
    const thread = opts.thread ?? defaultThread;
    const log = opts.log ?? defaultLog;
    const host = chooseModelWorkerHost(process.env, !!fork, hostState().processBroken);
    if (host === 'thread' || !fork) return thread(script, opts.env) as unknown as Worker;
    try {
        return new ProcessWorker(script, {
            ...opts,
            fork,
            thread,
            log,
            platform: opts.platform ?? process.platform,
        }) as unknown as Worker;
    } catch (e) {
        markProcessBroken(`process could not be started (${asError(e).message})`, opts, log);
        return thread(script, opts.env) as unknown as Worker;
    }
}

/** Lets a model that nobody uses ask whether a meeting runs: it then stays for longer. */
export function setMeetingProbe(meetingRuns: () => boolean): void {
    hostState().meetingRuns = meetingRuns;
}

/** A meeting starts: the models that rest come back now, so that its first question does not wait for them. */
export function wakeRestingModels(): void {
    for (const wake of [...(hostState().resting ?? [])]) wake();
}

/** How long a model stays when nobody asks; during a meeting MODEL_UNUSED_MS. */
export const MODEL_RESTS_AFTER_MS = 5 * 60_000;

/** So many times in a row it may fail to come back and still counts as loaded. */
const MAX_FAILED_RETURNS = 3;

export interface RestingModel {
    /** Its worker while the model is loaded, else null. */
    worker(): unknown;
    /** An answer is still owed. */
    busy(): boolean;
    /** End this worker. The model goes on counting as loaded: the next request starts it again. */
    end(worker: any): void;
    /** Load it again, for a meeting that starts. */
    wake(): void;
}

/**
 * Ends the process of a model that nobody uses, which gives all of its memory
 * back. Only a process: a thread keeps most of what the engine took, so there
 * the worker unloads the model itself, after MODEL_UNUSED_MS.
 *
 * 2026-12-29, macOS, the bundled search model: 129 MB in the main program
 * before it was loaded in a thread there, 377 with it, 230 after the thread had
 * gone, 267 after the second time. In a process: 118 to 134 all along, and the
 * next question has the model again in 0.4 s.
 */
export class ModelRest {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private lastUsed = 0;
    private isResting = false;
    private failedReturns = 0;
    private readonly bringBack = () => this.model.wake();

    constructor(private readonly model: RestingModel) {}

    /** Its process was ended because nobody asked. */
    get resting(): boolean {
        return this.isResting;
    }

    /** The model is loaded and was asked now: the wait starts over. */
    used(): void {
        this.stop();
        this.lastUsed = Date.now();
        this.watch();
    }

    /** It was replaced, did not come back three times, or the app is quitting. */
    stop(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.isResting = false;
        this.failedReturns = 0;
        hostState().resting?.delete(this.bringBack);
    }

    /**
     * It could not be loaded. True when that was on its way back and it still counts as loaded, so that the next
     * question tries again: with a no, meaning-based search was off until something was indexed. Not after the
     * third time in a row, and not when its files are the reason (`forGood`): then the search goes on by words.
     */
    failed(forGood: boolean): boolean {
        if (this.isResting && !forGood && ++this.failedReturns < MAX_FAILED_RETURNS) return true;
        this.stop();
        return false;
    }

    private watch(): void {
        const timer = setTimeout(() => {
            if (this.timer !== timer) return;
            this.timer = null;
            let meeting = false;
            try { meeting = hostState().meetingRuns?.() === true; } catch { /* then it is not known: the shorter wait */ }
            if (this.model.busy() || Date.now() - this.lastUsed < (meeting ? MODEL_UNUSED_MS : MODEL_RESTS_AFTER_MS)) { this.watch(); return; }
            const worker = this.model.worker() as { host?: ModelWorkerHostKind } | null;
            if (worker?.host !== 'process') return;
            this.isResting = true;
            (hostState().resting ??= new Set()).add(this.bringBack);
            this.model.end(worker);
        }, MODEL_RESTS_AFTER_MS);
        timer.unref?.();
        this.timer = timer;
    }
}

export function __resetModelWorkerHostForTests(): void {
    hostState().processBroken = null;
}
