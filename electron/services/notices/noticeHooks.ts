// Server notices (2026-12-21): the two things other main-process code tells the
// notice service, without importing it. NoticeService pulls in Electron, the
// settings and the notice client; these hooks import nothing, so any module may
// use them (the usage reads, the AI requests, the licence store's identity
// headers). Each main-process file is its own esbuild bundle, so the one
// service instance is found on globalThis, where NoticeService.getInstance()
// puts it. Before that (or in a build without it) the hooks do nothing.
//
// No platform branches: the same on macOS and Windows.

/** Where NoticeService.getInstance() keeps the one instance. */
export const NOTICE_SERVICE_SLOT = Symbol.for('natively.notices.service');

/** The response header natively-api puts on a successful keyed answer. */
export const NOTICES_VERSION_HEADER = 'x-natively-notices';

interface NoticeServiceHooks {
  noteServerVersion(v: string): void;
  noteCredentialsChanged(): void;
}

function service(): NoticeServiceHooks | undefined {
  return (globalThis as unknown as Record<symbol, NoticeServiceHooks | undefined>)[NOTICE_SERVICE_SLOT];
}

/**
 * Any keyed natively-api response: pass its x-natively-notices header (the
 * server's notice set version) on, so a changed set is checked within minutes
 * instead of at the next daily check. Never throws, never reads the body.
 * Returns the response it was given, so a call can read
 * `noteNoticesVersion(await fetch(url, init))`.
 */
export function noteNoticesVersion<T extends { headers?: { get(name: string): string | null } } | null | undefined>(res: T): T {
  try {
    const v = res?.headers?.get?.(NOTICES_VERSION_HEADER);
    if (typeof v === 'string' && v) service()?.noteServerVersion(v);
  } catch { /* the header is a hint, never in the caller's way */ }
  return res;
}

/**
 * A fetch (or fetch-like) whose answers pass x-natively-notices on, for keyed
 * natively-api calls that hand a fetch to code that reads the response itself
 * (the share link, repository briefs, the training uploader in premium/).
 * The answer is returned untouched; a failed request is not seen here.
 */
export function withNoticesVersion<A extends unknown[], R>(fetchImpl: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    const res = await fetchImpl(...args);
    noteNoticesVersion(res as unknown as { headers?: { get(name: string): string | null } });
    return res;
  };
}

/**
 * Who is calling may have changed (a licence stored or removed, a key or trial
 * saved). Cheap: the service checks again only when its identity fingerprint
 * moved. Never throws.
 */
export function noticeCredentialsChanged(): void {
  try { service()?.noteCredentialsChanged(); } catch { /* best effort */ }
}
