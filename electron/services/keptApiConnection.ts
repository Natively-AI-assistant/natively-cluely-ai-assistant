/**
 * Keeps the connection to the Natively server open between two questions (2026-12-25).
 *
 * Node's fetch closes a connection after 4 idle seconds; the server does so
 * after 60 (measured). Questions are further apart than 4 seconds, so nearly
 * every one first paid for a new connection: 286 ms to the first byte instead
 * of 97 ms, from India. Only the two requests an answer waits for use the kept
 * connection. Every other request, and every other server, stays as it was.
 *
 * A kept connection can be dead without a word. So it is not used again when
 * the computer's addresses changed (another Wi-Fi, a VPN switched on or off) or
 * when more time passed than it may be kept (sleep: timers stand still, the
 * clock does not). The system checks it every 10 seconds, which also stops a
 * router from forgetting it. And when it turns out to be closed at the moment
 * of the request, the request is sent once more on a new one, as browsers do.
 * Only at that moment: a connection that drops later took the question with it,
 * and the server may be answering it already. So does one that was opened for
 * this question: it was not closed before, whatever happened to it since.
 *
 * With a proxy set in the environment Node uses another kind of pool, which
 * knows the proxy: then nothing here applies.
 *
 * No platform branches. Injected fetch, clock and addresses; type-erasable
 * TypeScript only: the test imports this file directly.
 */
import os from 'node:os';

/** Less than the server's 60 seconds, so that this side closes first. */
export const KEEP_MS = 50_000;
const CHECK_MS = 10_000;
/** No answer at all for this long: the connections that were open before are not trusted again. */
const SILENT_MS = 1_500;
/** A connection that was closed says so within one round trip. */
const CLOSED_BEFORE_MS = 1_000;
/** The end of a response follows its last word at once. */
const END_MS = 2_000;

const WAITED_FOR = /^\/v1\/(chat|embed)$/;
const CLOSED = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'ECONNABORTED', 'EPIPE']);
/** Another request let go of the pool just before this one was sent. */
const NOT_SENT = new Set(['UND_ERR_CLOSED', 'UND_ERR_DESTROYED']);

interface Pool { close(): Promise<void>; on?(event: 'connect', listener: () => void): unknown }
type PoolClass = new (options: Record<string, unknown>) => Pool;
type Init = RequestInit & { dispatcher?: unknown };

export interface KeptConnectionOptions {
  /** e.g. https://api.natively.software */
  apiOrigin: string;
  keepMs?: number;
  now?(): number;
  addresses?(): string;
  poolClass?(): PoolClass | null;
}

/** The pool class behind Node's own fetch, or null when the process uses another kind (a proxy). */
export function plainPoolClass(): PoolClass | null {
  if (!globalThis.Headers) return null; // reading one of its names loads fetch's library
  const shared = globalThis as unknown as Record<symbol, { constructor?: { name?: string } } | undefined>;
  const pool = shared[Symbol.for('undici.globalDispatcher.2')] ?? shared[Symbol.for('undici.globalDispatcher.1')];
  return pool?.constructor?.name === 'Agent' ? pool.constructor as unknown as PoolClass : null;
}

/**
 * The addresses this computer can reach the server from. Compared only, never
 * stored or sent. Link-local ones (fe80) come and go by themselves on macOS.
 */
export function currentAddresses(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string {
  return Object.values(interfaces).flatMap((list) => list ?? []).filter((entry) => !entry.internal)
    .map((entry) => entry.address).filter((address) => !address.toLowerCase().startsWith('fe80')).sort().join(' ');
}

export function keepApiConnection(original: typeof fetch, opts: KeptConnectionOptions): typeof fetch {
  const { keepMs = KEEP_MS, now = Date.now, addresses = () => currentAddresses(), poolClass = plainPoolClass } = opts;
  const apiOrigin = new URL(opts.apiOrigin).origin;
  let pool: Pool | null = null;
  let answered = false;
  let opened = 0;
  let usedAt = 0;
  let usedFrom = '';

  /** The next request gets a new connection. One that is still being answered on the old pool goes on. */
  const letGo = (): void => {
    const old = pool;
    pool = null;
    answered = false;
    void old?.close().catch(() => { /* already gone */ });
  };

  const currentPool = (): Pool | null => {
    const at = now();
    const from = addresses();
    if (pool && (Math.abs(at - usedAt) > keepMs || from !== usedFrom)) letGo();
    if (!pool) {
      const Agent = poolClass();
      if (!Agent) return null;
      pool = new Agent({ keepAliveTimeout: keepMs, keepAliveMaxTimeout: keepMs, connect: { keepAliveInitialDelay: CHECK_MS } });
      pool.on?.('connect', () => { opened += 1; });
    }
    usedAt = at;
    usedFrom = from;
    return pool;
  };

  /** The kept pool for a request an answer waits for, else null: that request goes out as it always did. */
  const poolFor = (input: unknown, init: Init | undefined): Pool | null => {
    try {
      if (typeof init?.body !== 'string' || init.dispatcher || !(typeof input === 'string' || input instanceof URL)) return null;
      const url = new URL(input);
      return url.origin === apiOrigin && WAITED_FOR.test(url.pathname) ? currentPool() : null;
    } catch {
      return null;
    }
  };

  return async function natively_kept_fetch(this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
    const [input, init] = args as [Parameters<typeof fetch>[0], Init | undefined];
    const mine = poolFor(input, init);
    if (!mine) return original.apply(this, args);

    const send = async (on: Pool | null): Promise<Response> => {
      const response = await original.call(this, input, (on ? { ...init, dispatcher: on } : init) as RequestInit);
      if (on && on === pool) { answered = true; usedAt = now(); }
      return response;
    };
    const wasOpen = answered;
    const openedBefore = opened;
    const startedAt = now();
    try {
      return await send(mine);
    } catch (error) {
      const failed = error instanceof TypeError;
      // A cancel says nothing about the connection, unless nothing came back for seconds.
      if (mine === pool && (failed || now() - startedAt >= SILENT_MS)) letGo();
      const code = (error as { cause?: { code?: string } })?.cause?.code ?? '';
      const onKept = wasOpen && opened === openedBefore;
      const again = failed && (NOT_SENT.has(code) || (onKept && CLOSED.has(code) && now() - startedAt < CLOSED_BEFORE_MS));
      if (!again || init?.signal?.aborted) throw error;
      return send(poolFor(input, init));
    }
  } as typeof fetch;
}

/**
 * For a response whose last word was read ("[DONE]"): what is missing is only
 * its end, which can come a moment later. Cancelling it there would close the
 * connection, and the next question would pay for a new one after all.
 */
export function readToItsEnd(reader: ReadableStreamDefaultReader<Uint8Array>, limitMs = END_MS): void {
  const timer = setTimeout(() => { reader.cancel().catch(() => { /* already torn down */ }); }, limitMs);
  const readOn = (): void => {
    reader.read().then(({ done }) => (done ? clearTimeout(timer) : readOn()), () => clearTimeout(timer));
  };
  readOn();
}
