/**
 * The worker's end of a local-model worker's message channel. The same worker
 * script runs in either of two hosts (utils/modelWorkerHost.ts):
 *
 *   - a worker_threads thread inside the main process: worker_threads'
 *     parentPort, which hands 'message' listeners the value itself;
 *   - an Electron utility process: process.parentPort, whose 'message' events
 *     carry the value as `{ data }`.
 *
 * hostPortFor() gives both the worker_threads shape, so the worker's code does
 * not change. In a utility process a message the host posts before the worker
 * listens is dropped, so the worker calls announceToHost() as the LAST line of
 * its script (every listener is attached by then) and the host holds its
 * messages until that hello. A thread receives everything from the start: it
 * needs no hello and sends none.
 *
 * No Electron or Node import: the host objects are arguments, so tests pass
 * stand-ins for both shapes.
 */

export interface HostPort {
    /** True in a utility process. */
    readonly utility: boolean;
    postMessage(message: unknown, transfer?: readonly any[]): void;
    on(event: 'message', listener: (message: any) => void): void;
}

/** worker_threads' parentPort, or null on the main thread. */
export interface ThreadPortLike {
    postMessage(message: unknown, transfer?: readonly any[]): void;
    on(event: 'message', listener: (message: any) => void): unknown;
}

/** process.parentPort in an Electron utility process; absent elsewhere. */
export interface UtilityPortLike {
    postMessage(message: unknown): void;
    on(event: 'message', listener: (event: { data: any }) => void): unknown;
}

/** What the worker posts once it listens, in a utility process only. */
export const HOST_HELLO = Object.freeze({ type: 'hello' as const });

export function hostPortFor(
    threadPort: ThreadPortLike | null | undefined,
    proc: { parentPort?: UtilityPortLike | null },
): HostPort | null {
    if (threadPort) {
        return {
            utility: false,
            postMessage: (message, transfer) => threadPort.postMessage(message, transfer as any[] | undefined),
            on: (event, listener) => { threadPort.on(event, listener); },
        };
    }
    const port = proc?.parentPort;
    if (!port) return null;
    return {
        utility: true,
        // A utility process's port moves no ArrayBuffers (only MessagePorts):
        // what the worker sends is copied, so a transfer list is left out.
        postMessage: (message) => port.postMessage(message),
        on: (_event, listener) => { port.on('message', (event) => listener(event?.data)); },
    };
}

/** The worker listens now: in a utility process, tell the host so it sends what it holds. */
export function announceToHost(port: HostPort | null): void {
    if (port?.utility) port.postMessage(HOST_HELLO);
}

/** How long a failing utility process gives its last message to leave before it ends. */
export const FAILURE_EXIT_DELAY_MS = 100;

/**
 * End the worker after a failure it already reported, with a non-zero code the
 * host reads as "stopped unexpectedly". A thread: process.exit(code), as
 * before. A utility process: its own exit runs onnxruntime 1.22's teardown,
 * which aborts and writes a crash dump blaming onnxruntime for a failure that
 * was not its own (utils/modelWorkerHost.ts). It is killed instead, a moment
 * after its last message: no dump, and the host sees 9 (SIGKILL) on macOS or
 * 1 on Windows.
 */
export function endWorkerAfterFailure(
    port: HostPort | null,
    code: number,
    proc: { pid: number; exit(code?: number): void; kill(pid: number, signal?: string): unknown } = process,
    later: (fn: () => void, ms: number) => unknown = setTimeout,
): void {
    if (!port?.utility) {
        proc.exit(code);
        return;
    }
    later(() => { proc.kill(proc.pid, 'SIGKILL'); }, FAILURE_EXIT_DELAY_MS);
}

type UncaughtProc = {
    pid: number;
    version: string;
    stderr: { write(text: string): unknown };
    on(event: 'uncaughtException' | 'unhandledRejection', listener: (err: unknown) => void): unknown;
    exit(code?: number): void;
    kill(pid: number, signal?: string): unknown;
};

/**
 * In a utility process, an uncaught exception or an unhandled rejection ends
 * the worker without Node's own exit, which runs onnxruntime 1.22's teardown:
 * that aborts (measured on macOS: a crash dump, child-process-gone 'crashed',
 * exit 6) and files a JavaScript error as a native crash in onnxruntime. The
 * error is written to stderr the way Node writes it, ending in "Node.js v...",
 * which the host turns into the worker's 'error' event (uncaughtErrorFrom in
 * utils/modelWorkerHost.ts), and the process is then killed as after any
 * other failure. A thread keeps Node's own behaviour.
 */
export function endOnUncaughtError(
    port: HostPort | null,
    proc: UncaughtProc = process as unknown as UncaughtProc,
    later: (fn: () => void, ms: number) => unknown = setTimeout,
): void {
    if (!port?.utility) return;
    let ending = false;
    const fail = (err: unknown): void => {
        if (ending) return;
        ending = true;
        const text = err instanceof Error
            ? (err.stack || `${err.name}: ${err.message}`)
            : `Uncaught ${String(err)}`;
        try { proc.stderr.write(`${text}\n\nNode.js ${proc.version}\n`); } catch { /* the exit code still tells */ }
        endWorkerAfterFailure(port, 1, proc, later);
    };
    proc.on('uncaughtException', fail);
    proc.on('unhandledRejection', fail);
}

